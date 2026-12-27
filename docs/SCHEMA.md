# Hax database schema

Two databases, one shape.

| | Postgres (Supabase) | IndexedDB (Dexie) |
| --- | --- | --- |
| Role | source of truth, multi-device | the shop's working copy on one phone |
| File | `supabase/migrations/0001_init.sql` | `lib/db/schema.ts` |
| Types | SQL enums | `lib/domain.ts` + `types/domain.ts` |

Table names, column names and enum values are **identical** on both sides so a
row can be replayed to PostgREST without a mapping layer.

---

## Entity map

```mermaid
erDiagram
  businesses ||--o{ branches : has
  businesses ||--o{ users_roles : employs
  branches   ||--o{ users_roles : "pins cashier to"
  businesses ||--o{ categories : groups
  businesses ||--o{ suppliers : buys_from
  categories ||--o{ products : contains
  suppliers  ||--o{ products : supplies
  products   ||--o{ stock_levels : "counted at"
  branches   ||--o{ stock_levels : holds
  products   ||--o{ stock_movements : moves
  branches   ||--o{ sales : records
  sales      ||--o{ sale_items : contains
  sales      ||--o{ payments : settled_by
  businesses ||--o{ customers : serves
  customers  ||--o{ customers_credit_ledger : owes
  sales      ||--o{ customers_credit_ledger : "credit sale"
  businesses ||--o{ expenses : spends
  businesses ||--o{ momo_parsed_messages : reconciles
  sales      ||--o{ efris_tax_records : "files with URA"
  sales      ||--o{ escrow_transactions : "protected order"
  businesses ||--o{ audit_logs : "immutable trail"
  businesses ||--o{ devices : "syncs from"
  businesses ||--o{ sync_operations : replays
```

---

## The sync block

Every mutable table carries the same six columns. This is what makes a week
offline survivable.

| Column | Type | Purpose |
| --- | --- | --- |
| `sync_status` | `sync_status` enum | `pending` → `synced`, or `conflict` |
| `version` | `integer` | optimistic concurrency; server rejects stale writes |
| `created_at` | `timestamptz` | row birth, never changes |
| `updated_at` | `timestamptz` | touched by `fn_touch()` on every update |
| `deleted_at` | `timestamptz` | soft delete — history is never destroyed |
| `last_device_id` | `text` | which phone wrote it (conflict forensics) |

Idempotency lives in one column: `sales.client_uuid` is globally unique.
A till that retries after a dropped response hits the unique constraint and the
server returns the existing sale instead of charging twice.

---

## Tables

### Tenancy

| Table | Key columns | Notes |
| --- | --- | --- |
| `businesses` | `name`, `tin`, `category`, `currency`, `district`, `logo_emoji`, `logo_url`, `plan`, `plan_status`, `trial_ends_at`, `owner_user_id`, `efris_device_id`, `settings jsonb` | `tin` is validated as 10 digits; `category` is one of the **11** categories (`0012` added salon, workshop, momo_agent, hybrid); `settings.addons` lists the modules the shop runs — see [`CATEGORIES.md`](./CATEGORIES.md) |
| `branches` | `business_id`, `code`, `is_default`, `opens_at`, `closes_at` | unique `(business_id, code)`; a partial unique index allows only one default branch |
| `users_roles` | `business_id`, `branch_id`, `user_id`, `role`, `pin_hash`, `pin_hint`, `locale`, `is_active` | unique `(business_id, user_id)`; `branch_id = NULL` means all branches |
| `subscriptions` | `business_id`, `plan`, `status`, `amount_ugx`, `starts_at`, `current_period_end` | append-only (0008); a trigger keeps `businesses.plan` / `plan_status` / `trial_ends_at` in step |

### Catalogue

| Table | Key columns | Notes |
| --- | --- | --- |
| `categories` | `name`, `name_lg`, `emoji`, `sort_order` | |
| `suppliers` | `name`, `phone`, `district` | |
| `products` | `sku`, `barcode`, `cost_price`, `sell_price`, `wholesale_price`, `tax_rate`, `reorder_level`, `track_stock`, `expiry_tracked`, `base_unit` | money is `bigint`; unique `(business_id, sku)`, partial unique on barcode; trigram index on `name` for search |
| `product_units` | `product_id`, `unit_name`, `base_unit_multiplier` (bigint > 0), `retail_price`, `wholesale_price`, `wholesale_min_qty`, `barcode`, `is_default_sale_unit` | one row per sellable package (0009). Exactly **one** default per product (partial unique), barcode unique per business, `branch_id NULL` = price applies everywhere. `wholesale_price` cannot exist without a threshold |
| `category_templates` | `code`, `applies_to`, `fields` jsonb, `default_units` jsonb | global reference data (five rows, one per shop shape). Decides whether an intake asks for expiry, a batch number, size/colour or fractional weights |

### Stock — movements are the truth

| Table | Notes |
| --- | --- |
| `stock_levels` | one row per `(branch_id, product_id)`; `quantity` is **base units** (grams, millilitres, pieces); carries its **own** `reorder_level` (also base units) because a satellite shop reorders less than the main store; `avg_cost_per_base_unit` is money to 4 dp |
| `stock_movements` | signed `quantity` in **base units**; a `CHECK` enforces direction per movement type (`sale_out` must be negative, `purchase_in` positive); the running `quantity_after` is stamped by `fn_stock_before_insert()`; `fn_apply_stock_movement()` keeps `stock_levels` in step, **blends the weighted average cost** to 4 dp on `purchase_in`, and writes/consumes `stock_batches` (FEFO). `batch_id` names the batch that paid |
| `stock_batches` | one row per delivery (renamed from `product_batches` in 0009): `supplier_id`, `batch_number`, `buying_cost_per_base_unit` (4 dp), `initial_base_qty`, `remaining_base_qty`, `expiry_date`. `sum(remaining_base_qty)` must equal `stock_levels.quantity`; `v_batch_drift` lists any disagreement, `v_shelf_units` says the shelf in packages |
| `suppliers` | `terms`, `lead_days`, `is_active` (0005); the order sheet prints these on the PO |
| `purchase_orders` | `po_no` unique per business, `status` draft/sent/received/cancelled, `channel` whatsapp/ussd/sms/manual, `items` jsonb, and the **exact `message` that was sent** |

Movements are append-only. A wrong count is corrected with an `adjustment`,
never an edit — which is exactly what makes the audit trail reconcilable.

### Units and batches

One product has **one** physical quantity, counted in its smallest base unit
(`products.base_unit`). A 50 kg sack, a 2 kg pack, a half-kilo and a quarter-kilo
are four rows in `product_units` against the same product, each an exact whole
number of base units. Nothing is stored as a fraction and no product is
duplicated per pack size, so two counters scanning two pack sizes can never
disagree about the shelf.

| Concern | Where it lives |
| --- | --- |
| Pack → base conversion | `product_units.base_unit_multiplier`; `toBaseUnits()` in `lib/inventory/units.ts` |
| Street price vs wholesale | `retail_price`, `wholesale_price`, `wholesale_min_qty` on the same row |
| What a receipt line was | `sale_items.unit_name`, `base_unit_multiplier`, `base_qty` |
| What a delivery cost per base unit | `stock_batches.buying_cost_per_base_unit` (4 dp), `initial_base_qty` |
| What is left of that delivery | `stock_batches.remaining_base_qty`, consumed FEFO |
| Which fields a shop type is asked for | `category_templates.fields` (expiry, batch, size/colour, fractional weights) |
| Who writes the ladder | `lib/db/catalog.ts` (`saveProduct`) — one transaction for product, units, opening batch, audit and outbox |
| Who writes the *first* ladder | `lib/db/onboarding.ts` (`createBusiness`) — the starter catalogue writes an `OPENING` batch per stocked item; a shelf with no batch behind it made the first sale fail with "no batch explains" |
| What happens when the shelf outlives its batches | `lib/inventory/stock.ts` (`planShelfTake → unexplained`) never blocks the sale; the till writes a `RECONSTRUCTED` batch so the ledger explains the shelf again |
| Which ladder a shop starts on | `lib/inventory/presets.ts` (piece/packet/carton, grams/quarter/half/kg/sack, bottle/crate, custom) |
| How a delivery becomes batches | `lib/inventory/intake.ts` (`intakeMath`, `spreadInvoiceTotal`) then `receiveStock()` |
| Where the money in a batch is shown | `features/inventory/batch-health.tsx`, valued at `remaining_base_qty × buying_cost_per_base_unit` |

Money never rides on a float: costs per base unit are stored to four decimals,
weighted averages are blended in micro-shillings, and every quantity stays an
integer. `tests/units.test.ts` pins the arithmetic, including the case that
motivates all of it — one sack + three half-kilos + one quarter-kilo is exactly
51 750 g off the shelf.

### Sales & money

| Table | Notes |
| --- | --- |
| `sales` | `receipt_no` unique per business; `CHECK (total = subtotal - discount_total)`; void requires `voided_at` + `void_reason`; `client_uuid` unique |
| `sale_items` | **snapshots** `product_name`, `unit_price`, `unit_cost` — a later price change never rewrites history; `CHECK (line_total = quantity * unit_price - discount)`. Since 0014 it also snapshots the tax it was charged: `tax_class`, `tax_rate`, `tax_basis`, `tax_amount`, `net_amount`, `tax_rule_id`, with `CHECK (line_total = net_amount + tax_amount)` relaxed only for an exclusive line |
| `payments` | one row per movement of money; `direction in/out`; MoMo/Airtel rows must carry `provider_tx_id`, unique per business |
| `expenses` | operating costs, `category` enum, optional supplier link |
| `customers_credit_ledger` | **signed** `amount` (+ debt, − repayment) with `balance_after`; `CHECK` enforces sign per entry type; `entry_type` ∈ credit_sale, repayment, adjustment, writeoff |
| `customers` | `credit_limit`, `trust_score` 0–100, unique phone per business |

Ebanja (customer credit) is a ledger, never a "balance field". The balance is
`balance_after` of the newest entry, and it can always be proven from the rows.

### Reconciliation & compliance

| Table | Notes |
| --- | --- |
| `momo_parsed_messages` | raw SMS preserved verbatim + parsed `amount`, `sender_phone`, `transaction_id`, `balance_after`, `confidence`; `CHECK (confidence >= 0.75 OR status IN ('needs_review','ignored'))`; unique `(business_id, transaction_id)` |
| `efris_tax_records` | one per sale; `invoice_no` + `accepted_at` required when `status = 'accepted'`; stores the fiscal QR payload |
| `tax_obligations` | VAT, presumptive, PAYE, KCCA — due dates drive the Growth tab |
| `products.vat_class` | `standard` / `zero_rated` / `exempt`; a `CHECK` keeps `standard` at a rate above zero. Derived from `tax_rate` only once, at backfill |
| `tax_rules` | the configuration (see below): `scope` (business/category/product) + `scope_id`, `tax_class`, `rate`, `basis`, and an effective window. One open-ended rule per scope; a rate change closes the old window rather than editing it |
| `tax_postings` | the tax ledger: one row per class/rate per direction per document. `direction` (output/input), `net`/`tax`/`gross` with `CHECK (gross = net + tax)`, `period` (`YYYY-MM`, local), `source_type`/`source_id`. Refunds are the same rows with a flipped sign |
| `momo_parsed_messages` | `match_kind` (sale / kukopa / personal — the `kukopa` value is kept for backward compatibility and means ebanja), `matched_sale_id`, `matched_customer_id`, `reviewed_by`; unique on `(business_id, transaction_id)` |
| `escrow_transactions` | money held until delivery; `order_ref` (HX-4K7Q2), `release_code_hash` = sha256(order_ref + ':' + pin), `pin_attempts`, `confirmed_by`, courier, dispute reason |

### Trust & sync

| Table | Notes |
| --- | --- |
| `audit_logs` | append-only (trigger raises on UPDATE/DELETE); `before`/`after` JSONB, actor + role + device + IP |
| `shifts` | one attendant, one drawer, one period; `expected_*` recomputed from payments by `fn_shift_expected`, variance + reason required before close |
| `devices` | which phones sync, when they last did |
| `sync_operations` | server-side inbox: unique `(business_id, client_op_id)` makes replay idempotent |
| `document_sequences` | per-branch receipt counter; **no RLS policies at all**, only `fn_next_receipt_no()` (SECURITY DEFINER) can advance it, so receipt numbers cannot be forged |

### Bench & float — `0012_categories.sql`

Two tables, because these are records with money and promises attached rather
than display choices. The modules themselves live in `businesses.settings.addons`
on purpose: turning a panel off must never destroy the rows it wrote.

| Table | Key columns | Notes |
| --- | --- | --- |
| `service_tickets` | `ticket_no`, `customer_name`, `customer_phone`, `service_name`, `item_description`, `assigned_to`, `stage`, `estimated_total`, `deposit_paid`, `due_at`, `opened_at`, `closed_at`, `opened_by`, `opened_by_name` | `ticket_no` unique per branch (`T-0001`); `stage` in `queued / in_progress / waiting_parts / ready / collected / cancelled`, forward only on the client; `closed_means_stamped` ties "finished" to a `closed_at`; `deposit_paid <= estimated_total` — a deposit is recorded, never taken |
| `float_shifts` | `status`, `opening_float`, `commissions`, `withdrawals`, `closing_count`, `variance`, `opened_by*`, `closed_by*`, `opened_at`, `closed_at` | one open shift per branch (partial unique index); `float_closed_means_counted` requires a count *and* a variance to close; a short shift keeps its sign |

Both carry the standard sync block (`sync_status`, `version`, `updated_at`,
`deleted_at`, `last_device_id`), mirror `public.is_member(business_id)` in RLS,
and are mirrored into IndexedDB as Dexie **v9** stores of the same names, so the
bench and the float work with no signal.

### Payables — `0013_local_commerce.sql`

A delivery on account is a debt, not an expense: nothing left the till. The table
carries the supplier's own invoice number, the delivery-note number it arrived
with, the transport that was allocated into the goods, and a balance that moves
down in parts.

| Table | Key columns | Notes |
| --- | --- | --- |
| `supplier_invoices` | `supplier_id`, `supplier_name`, `invoice_no`, `delivery_note_no`, `po_id`, `subtotal`, `transport_cost`, `transport_basis`, `total`, `amount_paid`, `status`, `due_date`, `received_at`, `received_by`, `received_by_name` | `status` is `open / part_paid / paid / void` and is derived from `amount_paid` vs `total`, never set by hand; `paid_never_exceeds_total` refuses an over-payment at the database too |

Mirrored into IndexedDB as Dexie **v10**. `purchase_orders.items` gained
`quantity_received` per line and `purchase_orders.status` gained
`partially_received`, which is what a 12-of-20-sack delivery looks like.

`payments.reference` is now the proof that money moved for the three rails where a
third party holds it (MTN, Airtel, bank), and `payment_method` gained
`bank_transfer` in the same migration.

### Tax — `0014_tax.sql`

Tax stopped being a column on a product and became a record with a history. Two
tables, plus the snapshot columns on `sale_items`:

| Table | Key columns | Notes |
| --- | --- | --- |
| `tax_rules` | `scope`, `scope_id`, `tax_class`, `rate`, `basis`, `effective_from`, `effective_to`, `is_active` | `scope` is `business/category/product`; a non-business scope must carry `scope_id` and a business rule must not. `CHECK (effective_to >= effective_from)`. A partial unique index allows **one open-ended live rule per scope**, which is what makes "the rate today" a single answer |
| `tax_postings` | `posted_at`, `period`, `source_type`, `source_id`, `direction`, `tax_class`, `rate`, `basis`, `net`, `tax`, `gross`, `rule_id` | `CHECK (gross = net + tax)`; unique on `(source_type, source_id, direction, tax_class, rate, basis)` so a replayed write cannot double-post; `period` is the local `YYYY-MM` the report indexes on |

Both are RLS-scoped to the tenant (`is_member(business_id)`), and both are mirrored
into IndexedDB as Dexie **v11** stores of the same names. The v10 snapshot stays
frozen, so a phone on v10 is upgraded exactly once.

The design decisions — inclusive vs exclusive arithmetic, why zero-rated and
exempt are different boxes, what happens to a refund of a March sale in July, and
the full edge-case table — are in [`TAX.md`](./TAX.md).

### Access control — `0015_rbac.sql`

Access control stopped being a `role` column with three values.

| Table / column | Notes |
| --- | --- |
| `enum user_role` | gains `stock_clerk` (receives and counts, never sells) and `auditor` (reads cost, profit and the trail, writes nothing) |
| `users_roles.pin_salt`, `pin_iterations`, `pin_updated_at` | the PIN is a hex SHA-256 iterated 6,000 times over a per-person salt (`length(pin_hash) = 64` is enforced); the last two digits live in the client's `pin_hint` and nowhere else |
| `users_roles.failed_pin_attempts`, `pin_locked_until` | five wrong tries lock **that person** for five minutes — per person, not per device |
| `users_roles.permission_overrides` | `{"granted": [...], "revoked": [...]}` applied on top of the role matrix by `lib/rbac.ts`; a `CHECK` refuses a non-object or a non-array member |
| `staff_sessions` | `staff_id`, `staff_name`, `role` (both denormalised), `device_id`, `started_by` (`pin`/`switch`/`auto`), `started_at`, `ended_at`, `ended_reason`, `approved_by`. A **partial unique index** allows one open session per device; there is deliberately no delete policy |
| `audit_logs.session_id`, `approved_by`, `approved_by_name` | which session the action happened in, and which manager's PIN allowed it; `fn_immutable()` still refuses UPDATE and DELETE |
| `shifts.opened_session_id`, `closed_session_id`, `session_id` | a shift handed over between two people shows both names |
| `sales.approved_by`, `approved_by_name`, `session_id` | a discount above the limit is reported with the authority that allowed it |

### Serving prices and refundable empties — `0016_serving_and_deposits.sql`

A depot sells one bottle three ways and takes the crate back. Neither is a second
product, and neither is revenue.

| Table / column | Notes |
| --- | --- |
| `products.serving_prices` | jsonb `[{ condition, price_ugx, surcharge_ugx, is_active }]`, `condition` ∈ `WARM_TAKEAWAY / CHILLED_COUNTER / DINE_IN_BAR`, every price **per one base piece**. Three prices, one stock count (`lib/pos/serving.ts`) |
| `products.deposit_ugx` | refundable empty deposit per piece, whole UGX, `>= 0`. Charged on warm takeaway lines only; a soda opened at the bar carries no crate |
| `sales.deposit_total` | the part of `total` that is held, not earned. `sales_total_math` became `total = subtotal - discount_total + coalesce(deposit_total, 0)` |
| `crate_deposits` | one row per line that left with a deposit: `sale_id`, `receipt_no`, `product_id`, `quantity`, `unit_deposit`, `amount_ugx`, `status` (`held`/`refunded`), `held_at`, `refunded_at`, `refunded_by`. `CHECK (amount_ugx = unit_deposit * quantity)` and a refunded row must be dated and signed |

### Tester / opened stock — `0017_tester_tracking.sql`

A sealed piece opened for customers to try leaves sellable stock without a sale.
Without a row it looks like theft, so the table carries the whole story:

| Table / column | Notes |
| --- | --- |
| `testers` | `product_id`, `sku_variant` (shade/scent), `batch_id`, `opened_at`, `pao_months`, `opened_by(_name)`, `initial_qty_units`, `status` (`ACTIVE`/`EMPTY`/`DAMAGED`), `cost_expensed_ugx`, `reason` (`COUNTER_TESTER`/`SALON_USE`/`EXPIRED_WRITE_OFF`), `closed_at`, `closed_by(_name)`, `close_note`, `approved_by(_name)`, `override_reason` |
| checks | a closed row must be dated and signed, an open one must not pretend to be; an `override_reason` must be at least 5 characters |
| indexes | a **partial unique index** allows one `ACTIVE` tester per branch + product + variant, unless an override reason was written; plus `(branch_id, status)` and `(product_id, opened_at desc)` |
| `enum payment_method` | gains `internal` — a cost recorded where no cash moved |
| `enum expense_category` | gains `marketing` — samples, testers and demo stock |

The cost is posted in the same local transaction as the stock movement: one base
piece off the shelf, `cost_expensed_ugx` (the shelf's average cost per base unit)
into Marketing, and an audit row naming the manager whose PIN allowed it.
`payments` gets no row — the cash left at purchase, and a tester moves value
between two accounts rather than out of the drawer.

Mirrored into IndexedDB as Dexie **v14** (`testers`); `STORES_V13` stays frozen so
a phone on v13 upgrades exactly once. Nothing is deleted: closing a tester turns
its status and keeps its cost.

### Shelf / aisle locations — `0018_shelf_locations.sql`

Where stock physically lives, and the split between the shop floor and the store
room. A place, never a quantity:

| Table / column | Notes |
| --- | --- |
| `shelf_locations` | `zone`, `aisle`, `rack_level`, `bin_code` (`A3-M2`, `CHECK (bin_code ~ '^[A-Z0-9][A-Z0-9-]{0,11}$')`), `label`, `is_active`. One live code per branch (partial unique index); archiving is an UPDATE, never a delete |
| `products.shelf_location_id` | the bin the product lives in, `ON DELETE SET NULL` — a bin that disappears must not take the product with it |
| `products.qty_on_shelf` / `qty_in_store` | base units on the floor and in the store; both nullable, because "we have not counted the shelf" must not read as zero |
| `products.shelf_min_qty` | the refill point. `CHECK` requires a count to compare it against |

`qty_on_shelf + qty_in_store = stock_levels.quantity` is maintained client-side in
one transaction (`setShelfPlan`): the shelf number is clamped to what the branch
holds, the store number is the remainder, and **no movement, expense or payment is
written** — restocking a shelf changes placement, not ownership.

Mirrored into IndexedDB as Dexie **v15** (`shelf_locations`); `STORES_V14` stays
frozen so a phone on v14 upgrades exactly once. The product columns are optional,
so no existing store changes shape and every product row survives the upgrade.

Mirrored into IndexedDB as Dexie **v13** (`crate_deposits`); `STORES_V12` stays
frozen so a phone on v12 upgrades exactly once. Refunding never deletes: the row
keeps its amount, the person who handed the money back, and the shift it
happened in, so "what do we owe in empties?" is a sum over `status = 'held'`.

Mirrored into IndexedDB as Dexie **v12** (`staff_sessions`); `STORES_V11` stays
frozen so a phone on v11 upgrades exactly once. `businesses.settings` gains three
typed keys — `shared_device`, `discount_limit`, `require_void_approval` — all
optional, all off or at their default until a shop turns them on.

The policy behind the schema — why a stock clerk exists, how the lockout is
counted, and which permissions a manager may approve with a PIN — is in
[`RBAC.md`](./RBAC.md).

### Marketing — QR menu, rewards and SMS (Dexie v21)

The online add-on. Five stores, all additive, none of them on the till's path:

| Store | Holds | Key indexes |
| --- | --- | --- |
| `qr_stations` | a code per counter, table, chair, bay or room — `code`, `kind`, `scan_count` | `[business_id+code]`, `[branch_id+is_active]` |
| `reward_redemptions` | one welcome reward: `code` (`HAX4K9`), `status` (`ACTIVE / REDEEMED / EXPIRED`), `issued_at`, `expires_at`, `redeemed_by`, `shift_id`, `station_code` | `[business_id+code]`, `[business_id+status]`, `[customer_id+issued_at]` |
| `sms_campaigns` | the copy, the audience, `status` (`DRAFT / SCHEDULED / SENT / BLOCKED`), `recipients`, `segments`, `credits`, `blocked_reason` | `[business_id+status]` |
| `sms_messages` | one row per handset: phone, body, `status`, provider reference or error | `[campaign_id]`, `[business_id+status]` |
| `public_menus` | the published snapshot: `slug`, `payload` (`PublicMenuPayload`, version 1), `published_at`, `item_count` | `[slug]` |

`customers` gains six optional columns — `email`, `dob_month_day` (`MM-DD`, no
year), `source` (`QR_SCAN / TILL_CREDIT / MANUAL_ENTRY`), `sms_opt_in`,
`opt_out_at`, `visit_count`, `total_spent`, `tags` — and `products` gains three:
`show_on_qr_menu`, `menu_description`, `menu_photo_url`. Absent is the same as
visible, so a shop that turns the module on sees its real menu rather than a
blank one.

`businesses.settings.marketing` holds `enabled`, `slug`, `reward_label`,
`reward_expiry_days`, `sms_sender_id`, `sms_credits_balance`, `quiet_hours` and
`auto_publish`.

Mirrored into IndexedDB as Dexie **v21**; `STORES_V20` is frozen so a phone on
v20 upgrades exactly once and never sees the marketing stores a version early.
Rewards, customers and sent messages survive a drop back to Starter: a code the
shop promised a customer is not the plan's to withdraw.

The behaviour — the gate, the one-reward-per-phone rule, the segment arithmetic
and the opt-out — is in [`CRM.md`](./CRM.md).

### Platform governance — `0010_platform.sql`

The second half of the product. No merchant table is altered; these five are
read through platform helpers only (see [`PLATFORM.md`](./PLATFORM.md)).

| Table | Notes |
| --- | --- |
| `platform_admins` | `admin_id`, `user_id → auth.users`, `full_name`, `role` (`founder`/`support`/`moderator`), `is_active`. Deliberately **not** `users_roles`: a tenant role satisfies none of its policies |
| `business_subscriptions` | one row per business: `plan_tier` (`free_starter`/`pro_shop`/`enterprise_branch`), `status` (`trialing`/`active`/`past_due`/`suspended`), `billing_cycle`, `trial_ends_at`, `current_period_*`, `amount_ugx`, `balance_ugx`, `sms_credits_balance`, `onboarded_by_agent_code` (`^[A-Z0-9-]{4,16}$`), suspension reason |
| `subscription_payments` | the money: `method` (`mtn_momo`/`airtel_money`/`cash`/`bank_transfer`), `status` (`pending`/`confirmed`/`failed`/`refunded`), payer phone, `provider_tx_id` (unique), the period it buys. A tenant may only create a `pending` row |
| `system_health_logs` | `log_id`, `business_id` (null = platform-wide), `app_version`, `severity` (`warning`/`critical`), `error_summary`, `error_detail` JSONB, `resolved_at`/`resolved_by`/`resolution_note`. Never deleted |
| `platform_config` | single row (`check (id = 'platform')`): `maintenance_mode`, `maintenance_message`, `maintenance_ends_at`, `min_supported_app_version`, `announcement_banner`, `support_phone` |

Mirrored into IndexedDB as Dexie v8 stores of the same names (v9 adds the bench
and the float, v10 the payables), so the guardrail works offline. `trigger business_subscriptions_sync` keeps `businesses.plan`
(`free_starter→starter`, `pro_shop→growth`, `enterprise_branch→pro`) in step with
the tier, because the branch-limit trigger and the settings Plan card read the
legacy columns.

---

## Enums (shared vocabulary)

`user_role` · `business_type` · `product_unit` · `sync_status` · `sale_status` ·
`sale_channel` · `payment_status` · `payment_method` · `payment_direction` ·
`stock_movement_type` · `reference_type` · `credit_entry_type` ·
`expense_category` · `momo_provider` · `momo_message_status` · `momo_source` ·
`efris_status` · `escrow_status` · `tax_kind` · `tax_status` · `audit_action` ·
`outbox_status` · `vat_class` · `platform_role` · `subscription_tier` ·
`subscription_state` · `billing_cycle` · `billing_method` · `payment_state` ·
`health_severity` · `business_category` (11 values as of `0012`) · `payment_method` (gained `bank_transfer` in `0013`)

The same lists exist in `lib/domain.ts`; the UI reads labels from
`PAYMENT_META`, `ROLE_META`, `EXPENSE_LABELS`, `STOCK_MOVEMENT_LABELS`.

---

## Access control matrix

Enforced by RLS in `0002_rls.sql`. `⛔` = no policy exists for that verb.

| Table | Select | Insert | Update | Delete |
| --- | --- | --- | --- | --- |
| `businesses` | member | self (owner) | owner | ⛔ |
| `branches` | member | manager+ | manager+ | ⛔ |
| `users_roles` | member | owner | owner | ⛔ |
| `products` | member (cashier: not deleted) | manager+ | manager+ *(cost guard)* | owner |
| `stock_levels` | member | manager+ | manager+ | ⛔ |
| `stock_movements` | member | manager+ **or** cashier `sale_out` | ⛔ immutable | ⛔ immutable |
| `sales` | member | member (own branch) | manager+ *(void guard)* | ⛔ immutable |
| `sale_items` | member | member | manager+ | ⛔ immutable |
| `payments` | member | member | manager+ | ⛔ immutable |
| `customers` | member | member | manager+ | ⛔ |
| `customers_credit_ledger` | member | credit_sale/repayment by member, others manager+ | ⛔ immutable | ⛔ immutable |
| `expenses` | manager+ | manager+ | manager+ | manager+ |
| `momo_parsed_messages` | member | member | manager+ | ⛔ |
| `efris_tax_records` | member | member | manager+ | ⛔ |
| `tax_obligations` | member | manager+ | manager+ | ⛔ |
| `platform_admins` | platform admin | founder | founder | founder |
| `business_subscriptions` | own business + platform | platform | platform | ⛔ |
| `subscription_payments` | own business + platform | member, `status='pending'` only | platform | ⛔ |
| `system_health_logs` | own business + platform | member (own) + platform | platform (resolve) | ⛔ |
| `platform_config` | everyone (`true`) | — | founder | ⛔ |
| `escrow_transactions` | member | member | manager+ | ⛔ |
| `shifts` | member (branch) | member (open only) | manager+ **or** the opener while open | ⛔ |
| `audit_logs` | manager+ | member | ⛔ immutable | ⛔ immutable |
| `devices` / `sync_operations` | member | member | member | ⛔ / member |
| `document_sequences` | ⛔ | ⛔ | ⛔ | ⛔ |

Helpers: `current_user_role(business)`, `is_member()`, `is_owner()`,
`is_manager_up()`, `can_access_branch()` — all `SECURITY DEFINER` with a pinned
`search_path` to prevent search-path hijacking.

### Trigger-level guards

| Trigger | Effect |
| --- | --- |
| `fn_guard_product_cost` | Cashier updating `cost_price`, `wholesale_price` or `supplier_id` → `PERMISSION_DENIED` |
| `fn_guard_sale_void` | Cashier void → writes a `permission_denied` audit row, then raises |
| `fn_guard_sale_void` | Void without a ≥5-character reason → `check_violation` |
| `fn_immutable` | Any UPDATE/DELETE on audit, sales, sale_items, payments, movements, credit ledger |
| `fn_audit` | Auto-writes an audit row for products, stock, expenses, escrow, staff |
| `fn_stock_before_insert` / `fn_apply_stock_movement` | Stamps the running balance, then upserts `stock_levels` (weighted average in base units) and maintains `stock_batches` |
| `fn_next_po_no(business)` | Allocates PO-0007 server-side so two phones cannot print the same reference |
| `fn_apply_kukopa_payment(customer, amount, method, ref, when, note)` | Locks the customer's ledger, books the ebanja repayment and returns the new balance |
| `fn_reconcile_momo(message, kind, target, note)` | Turns a parsed SMS into a payment against a sale or a debt, or marks it personal (audited, no ledger row) |
| `fn_shift_before_close` | Recomputes expected cash/MoMo from payments, forces a written reason for a material variance, flags the shift |
| `fn_shift_audit` | Writes every cash-up to `audit_logs` (`shift_close` / `cash_variance`) |
| `fn_confirm_escrow(ref, pin)` | Hashes the PIN server-side; releases held funds, writes the merchant payment and the audit row; 5 wrong attempts locks the order |

### VAT status and EFRIS

`fn_set_vat_registration(business, boolean)` is Owner-only and writes both states
to `audit_logs` as `vat_registration`; `fn_queue_efris(record)` needs Manager and
above and logs the push as `efris_submitted`. `fn_confirm_delivery(po_no, pin)`
takes the delivery note PIN, stores only a bcrypt hash on the order, audits a
wrong guess as `permission_denied`, and is idempotent on a repeat.

### Owner-only profit

`get_profit_summary(business, from, to, branch?)` raises
`PERMISSION_DENIED` unless `is_owner()` is true. Revenue, COGS, gross profit,
VAT, operating costs, net profit, sale count and average ticket come back in one
row. Stock purchases are excluded from operating costs because they are already
in COGS.

---

## Views

| View | Purpose |
| --- | --- |
| `v_low_stock` | products at or below their **branch** reorder point, with `is_out_of_stock` |
| `v_credit_balances` | per-customer balance, overdue amount, days overdue and `over_limit`, derived from the ledger (newest balance minus invoices not yet due) |
| `v_sales_daily` | daily revenue, cost, gross profit, VAT and credit given per branch (Africa/Kampala day boundary) |
| `v_vat_month` | turnover and output VAT per branch per month, split standard / zero-rated / exempt (`fn_vat_of` = 18/118) |
| `v_input_vat_month` | VAT recoverable on stock purchases that carry a supplier invoice |
| `v_efris_queue` | receipts URA has not accepted, with retry count and rejection reason |
| `v_kukopa_debtors` | (0006) every customer with an ebanja, with days overdue (name kept for compatibility) |

All three use `security_invoker = true`, so RLS applies to the caller.

---

## Indexing strategy

Written for the two queries a shop actually runs: "today's sales at this
branch" and "what is running out".

- `sales (branch_id, sale_at desc)` and `(business_id, status, sale_at desc)`
- `sales (sync_status, updated_at) WHERE sync_status <> 'synced'` — the outbox scan
- `stock_movements (product_id, occurred_at desc)`, `(branch_id, occurred_at desc)`
- `customers_credit_ledger (customer_id, occurred_at desc)` and `(business_id, due_date)`
- `stock_levels` partial index `WHERE quantity <= reorder_level`
- `products` trigram index on `name` for counter search

---

## Translation review status

English (`locales/en.json`) and Luganda (`locales/lg.json`) are complete and
reviewed for tone. The remaining eight packs are deliberately partial and marked
`draft` or `starter` in `locales/languages.ts`; the picker shows their real
coverage so nobody thinks Lugbara is finished.

Before public launch each pack needs a native speaker pass on the vocabulary
where Ugandan usage varies by region: the tax words (`tax.presumptive`,
`tax.obligations`), escrow (`escrow.released`), the ebanja reminder tone
(`reminder.firmNote`), and the region headings themselves. Work the backlog with:

```bash
npx tsx scripts/check-i18n.ts --todo ach          # next keys, with English source
npx tsx scripts/check-i18n.ts --todo ach --write  # …as locales/ach.todo.json
```

`users_roles.locale` and `businesses.settings.locale` store the choice per
device/user (`text`, nullable); a `NULL` means "follow the device".

---

## Tenancy enforcement (0008)

| Object | Purpose |
| --- | --- |
| `enum business_category` | the 11 categories; `0012` added salon, workshop, momo_agent, hybrid (see [`CATEGORIES.md`](./CATEGORIES.md)) |
| `enum plan_code`, `enum plan_status` | `starter / growth / pro`, `trial / active / past_due / cancelled` |
| `public.plan_branch_limit(plan)` | 1 / 5 / unlimited |
| `trigger branches_plan_limit` | refuses a branch over the plan cap, whatever the client thinks |
| `trigger *_tenant_guard` | every insert must carry a `business_id` the caller is an active member of |
| `public.my_businesses()` | the business switcher's only query; returns the caller's tenants + role |
| `public.create_business(...)` | atomic self-service signup: business + first branch + owner + trial subscription |
| `trigger sales_receipt_no` | receipt numbers restart per tenant, never globally |
| `trigger subscriptions_sync_plan` | the newest subscription row is the truth for the business's plan |

`audit_logs`, `sales`, `sale_items`, `payments`, `stock_movements` and
`customers_credit_ledger` remain append-only. RLS is enabled on every table and
the policies are grouped by role helper (`is_member`, `is_owner`,
`is_manager_up`, `can_access_branch`) so a new table only has to pick one.

The full contract — including how the client mirrors it — is in
[`MULTI_TENANT.md`](./MULTI_TENANT.md).
