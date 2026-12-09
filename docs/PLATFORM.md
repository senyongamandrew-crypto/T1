# Platform controls — subscriptions, maintenance, health

Hax is two products in one Postgres: the **tenant half** (a shop's stock, sales,
books, staff) and the **governance half** (who operates the platform, what each
shop pays, whether the platform is open). `supabase/migrations/0010_platform.sql`
builds the second half and touches not one merchant table.

| Layer | Lives in | Who can read it | Who can write it |
| --- | --- | --- | --- |
| Tenant trading data | 0001–0009 | the shop's own members | the shop's own members, by role |
| `platform_admins` | 0010 | platform admins only | a founder |
| `business_subscriptions` | 0010 | the shop (its own row) + platform | a platform operator |
| `subscription_payments` | 0010 | the shop (its own rows) + platform | the shop may create a **pending** row; only an operator confirms |
| `system_health_logs` | 0010 | the shop (its own) + platform | the shop files its own; only an operator resolves |
| `platform_config` | 0010 | anyone with the API | a founder |

## 1. Why a separate admin table

`users_roles` answers "what may this person do inside *this* shop". A support
agent is not inside the shop at all — often they are in no shop. Putting them in
`users_roles` would have given them a tenant seat (and a branch, and a role badge).
`platform_admins` carries its own vocabulary:

```
founder    → everything, including money and other admins
support    → triage: set config, suspend/renew a shop, resolve a health log
moderator  → read-only oversight
```

`public.is_platform_admin()`, `is_platform_founder()` and
`is_platform_operator()` are the only doors, they are `security definer`, and
**no policy on a platform table can be satisfied by a `users_roles` row**. A shop
owner calling `select * from platform_admins` gets an empty set, not an error
that hints the table exists.

## 2. Subscriptions

One current row per business (`business_subscriptions`), plus the append-only
`subscriptions` history from 0008 which stays untouched.

| Column | Meaning |
| --- | --- |
| `plan_tier` | `free_starter` · `pro_shop` · `enterprise_branch` |
| `status` | `trialing` · `active` · `past_due` · `suspended` |
| `billing_cycle` | `monthly` · `annual` |
| `trial_ends_at`, `current_period_start/end` | the clock the guard reads |
| `amount_ugx`, `balance_ugx` | price of a period, and arrears |
| `sms_credits_balance` | automated ebanja reminder SMS left this period |
| `onboarded_by_agent_code` | field agent who closed the sale (`^[A-Z0-9-]{4,16}$`) |
| `suspended_at`, `suspended_reason` | shown to the shop, never hidden |

**The legacy columns stay.** `businesses.plan`, `plan_status` and `trial_ends_at`
are still read by the branch-limit trigger and the settings Plan card, so a
trigger (`business_subscriptions_sync`) mirrors tier → `plan_code`:

```
free_starter → starter   pro_shop → growth   enterprise_branch → pro
trialing → trial   active → active   past_due → past_due   suspended → cancelled
```

Every existing shop is backfilled on migration, and `businesses_default_subscription`
gives every new shop a row, so there is no window in which the app has no answer.

### Payments

`subscription_payments` records MTN MoMo / Airtel Money / cash / bank renewals.
The merchant never chooses the amount: `fn_request_subscription_renewal()`
computes `greatest(balance_ugx, tier_price_ugx(tier, cycle))` and inserts a
`pending` row. `fn_admin_confirm_subscription_payment()` is idempotent (a
duplicate webhook is not a duplicate charge), flips the subscription to `active`,
extends the period, clears the arrears and appends to the 0008 history table.

## 3. Health and config

`system_health_logs` is the platform's ear: app crashes (`app/error.tsx`), failed
offline-to-cloud syncs (`drainQueue`), and payment-webhook errors. `severity` is
`warning` or `critical`, `resolved_at`/`resolved_by`/`resolution_note` close the
loop, and **nothing is ever deleted** — the table is evidence.

`platform_config` is one row (`check (id = 'platform')`): `maintenance_mode`,
`maintenance_message`, `maintenance_ends_at`, `min_supported_app_version`,
`announcement_banner`, `support_phone`.

## 4. The merchant guardrail

```
lib/platform/access.ts   — pure rules: evaluateAccess(config, subscription, business, now, appVersion)
lib/platform/state.ts    — the synchronous snapshot + assertCanWrite(kind, { rails })
lib/db/platform.ts       — the four mirrors, renewal requests, health reporting
components/providers/platform-provider.tsx — computes the snapshot, refreshes on change
```

`fn_platform_access(business)` returns the config and the shop's billing state in
one call; the app mirrors it into IndexedDB (Dexie v8) so the answer survives a
week offline.

| State | Till | Writes | What the shop sees |
| --- | --- | --- | --- |
| `ok` | open | allowed | nothing (or the announcement banner) |
| `grace` (past due, inside 7 days) | open | allowed | amber strip: days left, period end |
| `maintenance` | **open** — the cloud is what pauses | local writes allowed; money rails refused | amber strip: what is paused, what is not, when it ends |
| `locked` (suspended / trial over / grace over) | closed | refused | renewal screen with arrears, MoMo prompt, "nothing was deleted" |

The guard is enforced **inside the write functions**, not just in the UI: 20 paths
across `lib/db/{pos,mutations,ledgers,inventory,settings}.ts` call
`assertCanWrite()` before touching a row. `completeSale` passes a `rails` flag
computed from the tenders themselves, so a maintenance window still records a
cash or ebanja sale while refusing one that needs MoMo/Airtel to confirm.

Two deliberate exceptions:

* **The queue always drains.** A sale that already happened is real money; a
  lapsed subscription must never drop it. Sync is not guarded.
* **An old build is warned, not bricked.** `min_supported_app_version` renders a
  red strip; it does not stop a cash counter mid-day.

### Maintenance is a cloud pause, not a closed shop

This replaced an earlier "emergency cash till" design, because that one still
stopped a duka from selling anything but cash during a window — a business cost
paid for a platform-side migration. The rule now:

* **Everything local keeps working.** Sales (cash, ebanja/credit), stock moves,
  expenses, shifts, settings: all written to IndexedDB and queued.
* **Only cloud-dependent paths pause.** MTN/Airtel collection, escrow, sync and
  new-device activation. The POS disables those two tender rows with a
  translated "Paused" placeholder rather than hiding them, so a cashier can
  explain the screen to a customer.
* **The queue still drains** when the window closes; nothing is lost or
  re-entered.

`MaintenanceBanner` (not a blocking screen) says exactly this, in the shop's
language, above the content.

## 5. Server-side companion

Client guards can be bypassed by anyone with the API key, so the check exists on
the server too: `assert_business_can_trade(business)` raises
`maintenance_mode`, `subscription_suspended` or `trial_expired`. It is
deliberately **not** wired into the offline queue drain.

Admin RPCs (what the private console in the next prompt will call):

* `fn_admin_set_platform_config(maintenance, message, ends_at, min_version, announcement, support_phone)`
* `fn_admin_set_subscription(business, tier, status, cycle, reason)`
* `fn_admin_confirm_subscription_payment(payment, provider_tx_id)`
* `fn_admin_resolve_health_log(log, note)`
* `fn_admin_add_admin(user, full_name, role)` — founder only

The console that drives all of this is documented in `docs/CONTROL_CENTER.md`
(route, RBAC, audit trail, the six tabs, and the reconciliation of maintenance
with offline trading).

## 6. How it is tested

* `tests/platform.test.ts` — 13 rules: paid-up, maintenance, suspension, trial
  expiry, grace window, unknown shop, missing subscription, old build, version
  compare, day maths, price and SMS-credit tables.
* `scripts/check-platform.ts` — the SQL surface (tables, enums, policies, RPCs,
  backfill), the Dexie mirrors, every guarded write path, and a real run: a
  suspended shop cannot sell/expense/repay/receive/settings, a maintenance window
  refuses MoMo/Airtel but accepts a cash or ebanja sale, a renewal becomes one
  pending row plus one outbox op, and an identical failure is logged once.
* `scripts/check-db.ts` — the queue still drains, and a conflict leaves a health
  report behind.
