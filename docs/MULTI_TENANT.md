# Multi-tenancy & self-service onboarding

One installation of Hax serves many shops. A phone can hold two tenants
side by side (a kiosk and a pharmacy), a shop can have several branches, and a
person can be an Owner of one business and a Cashier in another. Nothing in the
product may assume there is only one shop, and no shop may ever see another
shop's data.

This document is the contract. `scripts/check-tenancy.ts` enforces it on every
build.

---

## 1 · The tenancy model

```
auth.users (Supabase)
  └── users_roles ── membership: (user_id, business_id, role, branch_id?)
        │
        └── businesses ── the tenant root
              ├── branches          (1..n, capped by plan)
              ├── categories, products, customers, suppliers   ← business-wide
              ├── stock_levels, stock_movements, sales, …      ← business + branch
              ├── users_roles                                  ← the team
              ├── subscriptions                                ← billing history
              └── audit_logs                                   ← every change
```

Two keys decide visibility:

| key | meaning |
| --- | --- |
| `business_id` | which tenant owns the row. **Never null.** |
| `branch_id` | which shop floor the row happened on. `NULL` = business-wide (staff, customers, catalogue). |

Reference data that is genuinely shared by every branch — the catalogue, the
customer book, the staff list — is scoped by `business_id` only. Everything
transactional (stock, sales, payments, shifts, expenses, escrow) carries both.

### Local (IndexedDB)

The same shape exists offline in `lib/db/schema.ts`. Every store declares
`business_id`; every transactional store also declares `branch_id`, and the
composite indexes used by the screens are branch-first
(`[branch_id+occurred_at]`, `[branch_id+sale_at]`) so a big shop's history never
slows a small one.

Screens never query a whole store. `use-pos-data`, `use-inventory-data`,
`use-ledgers-data`, `use-growth-data`, `use-dashboard-data` and `use-shop` all
take `(businessId, branchId)` from `useSession()` / `useTenantScope()` and filter
on them. There is no "first business in the database" shortcut left anywhere —
`check-tenancy.ts` fails the build if one reappears.

### Server (Postgres)

`supabase/migrations/0002_rls.sql` established RLS; `0008_tenancy.sql` adds the
tenant language for self-service signups:

* `business_category` (11 categories as of `0012`), `plan_code`, `plan_status`.
* `public.my_businesses()` — the only sanctioned way for a client to list the
  shops it may open. It joins `users_roles` on `auth.uid()`, so it returns what
  RLS already permits and nothing else.
* `public.create_business(...)` — the single definer function that crosses a
  tenant boundary (the caller is not a member yet). Fixed argument list, one
  transaction: business + first branch + owner membership + trial subscription.
* `public.guard_business_id()` — a `before insert` trigger on every tenant table
  that raises unless `is_member(new.business_id)`. Defence in depth: even if a
  policy were dropped by mistake, a row cannot be written into a stranger's shop.
* `public.enforce_branch_limit()` — the plan cap (starter 1, growth 5, pro ∞) is
  a trigger, not a UI check.
* `subscriptions` is append-only, owner-writable, and keeps `businesses.plan`
  in sync through `sync_business_plan()`.

---

## 2 · Roles

Permissions are declared once in `lib/domain.ts` and mirrored by the RLS
helpers. Roles nest: **Cashier ⊆ Manager ⊆ Owner**.

| | Cashier | Manager | Owner |
| --- | --- | --- | --- |
| Sell, take payment, give credit | ✅ | ✅ | ✅ |
| Stock lookup | ✅ | ✅ | ✅ |
| Stock adjustments, purchases | — | ✅ | ✅ |
| Debtors book (`credit.view`) | — | ✅ | ✅ |
| MoMo reconciliation, EFRIS submit | — | ✅ | ✅ |
| Profit margins (`report.profit`) | — | — | ✅ |
| Tax & credit tools (`tax.view`) | — | — | ✅ |
| Staff, branches, settings | — | — | ✅ |

`TAB_ACCESS` maps each tab to the permission that unlocks it, and both navs
**filter** on it — a Cashier sees two tabs, not five greyed ones. Typing a URL
by hand hits `RequirePermission`, which explains the role boundary instead of
rendering another role's numbers. A Cashier who lands on `/home` is redirected
to the till, and their shift drawer (open / cash up) lives on the Sell screen
because they cannot open the dashboard.

---

## 3 · Branding comes from the tenant, never from code

Every header, receipt, SMS, WhatsApp message, purchase order and escrow link
renders the **active business row**:

* `businesses.name`, `logo_url` (or `logo_emoji`), `phone`, `district`, `address`,
  `tin`, `settings.collection`, `settings.receipt_footer`.
* `BusinessMark` shows the uploaded logo, then the emoji, and only falls back to
  the platform tile when a business has neither.
* Receipts skip a missing phone or TIN instead of printing `null`.
* The escrow pay link is `…/pay?b={business_id}&o={order_ref}`, so a buyer can never
  land in another shop, and no shop name is baked into a domain.
* Reminders print the shop's own collection number.

The demo dataset (`lib/db/seed`) is **opt-in**: `seedIfNeeded()` never invents a
business. A device with no tenant goes to `/onboarding`; a curious visitor can
press *Open a sample shop*, and `/settings → rebuild` restores it. That sample
shop is named `Sample Shop`, has no phone or TIN, and exists only because a human
asked for it.

---

## 4 · Onboarding (`/onboarding`)

Four screens, mobile-first, one job each. Nothing is saved until the last step,
so a half-finished signup leaves no orphan rows.

1. **Business profile** — name, owner name, one of 11 categories, district/city,
   `+256` phone, optional URA TIN, optional logo (emoji, or an image capped at
   200 KB and stored as a data URL).
2. **Presets** — the category pre-selects behaviour: expiry + batches for
   pharmacy / agro-inputs / food, size & colour variants for boutique,
   bulk→unit for wholesale / hardware / agro. Every switch stays editable.
3. **Branch & money** — branch name, default language from the 10-language
   registry, and an MTN MoMo / Airtel Money collection account.
4. **Starting stock & team** — a one-tap starter catalogue (6–8 real items per
   category with editable UGX prices and quantities), manual, CSV, or skip; plus
   an optional Manager or Cashier with a 4-digit PIN.

Finishing calls `createBusiness()` (`lib/db/onboarding.ts`), which writes the
business, first branch, owner membership, categories, starter products, opening
stock movements, audit rows and outbox ops in **one** Dexie transaction, sets a
30-day `growth` trial, switches the session to the new shop and lands on `/home`.

On the server the same thing happens through `public.create_business(...)`.

---

## 5 · Switching shops and branches

### 5.1 · What happens on launch

One login can hold a supermarket, a bar and a boutique, and each one opens a
different workspace — so the app never guesses:

| businesses on this phone | launch |
| --- | --- |
| none | `/onboarding`, the wizard |
| exactly one | straight into its Home — no extra tap for a single-shop owner |
| two or more | `/choose`, the **Choose a business** screen (once per tab) |

`/choose` is a launch question, not a destination: it has no nav tab. Each card
is a live row from IndexedDB — logo or initial mark, name, **trade badge** (from
that business's own feature config, falling back to the coarse shape), and its
default branch. Tapping a card writes `meta.session` and opens that trade's Home;
**Create new business** reopens the wizard; **Manage businesses** goes to
Settings. There is no sample tenant to fall back to: a device with no business
seeds nothing and shows the wizard.

The answer is remembered in `sessionStorage` (`hax_workspace_chosen`), so a route
change or a reload inside the same tab never re-asks; closing the app and opening
it again does. That is `lib/workspace/launch.ts`, and `needsBusinessChoice()` is
the single predicate the shell uses.

### 5.2 · Switching inside the app

`BusinessSwitcher` in the header, and the **Account & Preferences** sheet behind
the avatar, both list the other saved businesses for a one-tap jump, plus:

* **Switch business / view all** — back to `/choose`;
* **Add business** — reopens the wizard deliberately;
* **Branches of this business** — switch floor. A Cashier is pinned to their
  branch; other branches are shown but disabled with an explanation.

A switch persists `meta.session`, marks the launch question answered, and
**remounts the workspace** (the shell keys the page on `business.id`), so an open
tab, a stock filter or a half-typed sale from the old shop cannot survive into
the new one. Every screen re-reads `activeBusinessId` and its capabilities in the
same render.

### 5.3 · Category capabilities

What a trade may show is one table, `lib/categories/capabilities.ts`, keyed by
trade id with the coarse shape as the fallback. Screens ask the table — never the
category string, never their own `if (restaurant)`:

| flag | supermarket / retail | restaurant / café & bar | butchery & bakery |
| --- | --- | --- | --- |
| `hasBarcodeScanning` | ✓ | ✓ | ✓ |
| `hasMultiSizeReceiving` | ✓ | ✓ | ✓ |
| `hasRestaurantMenu` | — | ✓ | — |
| `hasKitchenPurchases` | — | ✓ | ✓ |
| `hasFoodModifiers` | — | ✓ | — |
| `hasQrSelfOrdering` | — | ✓ | — |
| `hasLiveOrdersQueue` | — | ✓ | — |

So a supermarket hides Menu & drinks, Kitchen purchases, dish/plate presets, the
QR menu tab in Marketing and the live order board, and keeps Stock, multi-size
Receive Stock, barcodes and wholesale tiers. `useCapabilities()` is the React
door to the table; `capabilitiesOfBusiness()` is the pure one for a stored row
(used by the Kitchen pass gate so a hidden screen cannot write anyway).
`tests/capabilities.test.ts` pins every trade and fails if a screen goes back to
reading the category string.

The choice is persisted in `meta.session`, so a reload, a cold start or an
offline day keeps working where the user was.

---

## 6 · Plans

| plan | price | branches |
| --- | --- | --- |
| Starter | UGX 0 | 1 |
| Growth | UGX 49,000 / month | 5 |
| Pro | UGX 129,000 / month | unlimited |

New businesses start on Growth **trial** for 30 days (`trial_ends_at`).
`/settings` shows the current plan, status, days left, branch usage, and the
owner's seat count. The branch cap is enforced in `addBranch()` **and** by a
Postgres trigger, so a stale client cannot exceed it.

---

## 7 · What the checks prove

`npx tsx scripts/check-tenancy.ts`:

1. every store carries `business_id`; every transactional store carries `branch_id`;
2. two tenants coexist in one IndexedDB — products, sales, customers, ledger,
   audit rows, devices and outbox ops never cross;
3. a fresh shop starts empty but sellable (categories + starter stock + owner);
4. the invited cashier is branch-pinned, the owner is not;
5. roles nest, `TAB_ACCESS` is valid, plan limits are ordered;
6. every SQL table has RLS, every policy exists, the guard trigger and
   `my_businesses()` and `create_business()` are present, `subscriptions` is
   append-only;
7. no demo shop name / phone / branch name appears in UI source;
8. no screen hook reads the whole store or "the first business".

`npm run check:all` runs this plus the eleven domain checks and the i18n pack
checks (10 languages, 802 keys, complete English + Luganda).
