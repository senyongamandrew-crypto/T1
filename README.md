# Hax — the shop ledger for Ugandan MSMEs

An offline-first ledger and till for the Ugandan shop counter: retail shops,
wholesalers, pharmacies, hardware stores and social-commerce sellers.

Built for the phone that is actually in the shopkeeper's hand — a 1–2 GB RAM
Android on a metered connection in Kikuubo — not for a demo laptop.

**Step 1 (this commit) delivers the foundation:** the design system, the app
shell at every breakpoint, the offline data layer, the complete PostgreSQL
schema with row-level security, and five working tab previews seeded with a
real Ugandan trading history. Feature modules land from Module 1 onward.

```
Next.js 15 (App Router) · TypeScript · Tailwind · Shadcn/Radix
PostgreSQL 15 / Supabase · Dexie.js + IndexedDB · PWA
```

---

## Run it

```bash
npm install
npm run dev            # http://localhost:3000
```

No backend, no env vars, no sign-up: the first screen is `/onboarding`, where an
owner names their shop, picks a category, gets a starter catalogue and is selling
in four steps. Everything after that works entirely offline. A visitor who only
wants to look can load a sample shop from that screen.

```bash
npm run build          # production build (all routes prerendered)
npm run typecheck      # tsc --noEmit
npx tsx scripts/check-db.ts     # seeds a fake IndexedDB and drains the sync queue
npx tsx scripts/check-seed.ts   # asserts the demo ledger balances
npx tsx scripts/check-i18n.ts   # 10 language packs: keys, placeholders, coverage
npx tsx scripts/check-tenancy.ts # two shops in one DB, roles nest, RLS + tenant guard
npx tsx scripts/check-ui.ts      # routes, panels, demo ids, design system, failure paths
npm run check:all               # every check, sixteen suites
```

Database (optional, needs a Postgres 15+):

```bash
for f in supabase/migrations/000*.sql; do psql "$DATABASE_URL" -f "$f"; done
# 0008 adds the onboarding categories, plans, subscriptions, my_businesses()
# and create_business() — see docs/MULTI_TENANT.md
psql "$DATABASE_URL" -f supabase/seed.sql
```

### The masthead and the account sheet

The phone masthead is two regions: **who/where** on the left — logo, business
name with its switcher chevron, and one line carrying the branch and the signed-in
role — and **two controls** on the right, a sync icon that shows a count only
while the queue has work, and the avatar. The language button and the bare number
that sat beside it are gone; they moved into the sheet behind the avatar, where
they have a label.

The sheet — account and preferences — is one drawer with six blocks in the order
a person asks: operator and shift (avatar, name, role, "On shift since 09:12" or
"Off shift"), sync queue with a live count and a Sync Now that flushes it,
app language, a Settings row ("Printer, receipts, business info"), the theme and
viewer-role preferences, and the two drawer actions — **Switch Operator** and
**End Shift / Cash-Up** — which open the same hand-over and cash-up dialogs the
till's banner uses, so "expected in the drawer" means one thing.

### The bottom bar

Five taps, whatever the role. `mobileNav()` in `components/shell/nav-items.ts`
splits the role's screens: Home, Sell, Stock and Ledgers stay in the bar, and
everything else — Growth, CRM & Marketing, Team, Audit trail, and a service
shop's Operations — opens from a `More` sheet with a real label, a line of
description and the same badges. Five screens or fewer get a flat bar and no
sheet. `More` carries the active highlight whenever the current screen is one of
its own, and the row is a computed grid, so no cell can be squeezed into
truncating a label. Above `lg` the sidebar still lists every entry, unchanged.

---

## What is in the box

| Area | State |
| --- | --- |
| App shell (two-region mobile header, account & preferences sheet, 5-tab bar with a `More` grid, desktop sidebar) | **Working** |
| Theme system: light / dark / system + Outdoor contrast | **Working** |
| 10-language registry (EN · LG · SW · XOG · NYN · CGG · TTJ · ACH · LGG · KDI), searchable, persisted; a language becomes selectable only when its pack covers every screen | **Working** |
| Offline sync badge, queue drawer, conflict state | **Working** (simulated transport) |
| Role switching + permission gating (Owner/Manager/Cashier) | **Working** |
| **Self-service onboarding** — 4-step wizard, 11 categories, per-category starter catalogue, staff PIN | **Working** |
| **Multi-tenancy** — several businesses per phone, per-tenant branding, plan limits | **Working** |
| Sample data: 3 branches, 30 products, 30 days of trading (opt-in) | **Working** |
| PostgreSQL schema + RLS + triggers | **Written and parse-verified** |
| **Module 1 · Sell** — package-aware cart, voice entry, split tender across cash / MTN / Airtel / **bank slip** / customer tab, transaction references, pickup vs delivery, escrow pay link, receipts | **Working** |
| **Module 2 · Stock** — master list, product & packaging builder, bulk intake with **transport landed into batch cost**, **on-account deliveries with terms**, **partial deliveries against an order**, batch health, wastage, pack-level supplier orders (WhatsApp / SMS) | **Working** |
| **Multi-unit shelf** — sacks, half-kilos and cartons on one product; tiered wholesale prices; supplier batches with expiry | **Working** (builder, till, stock and orders all read the ladder) |
| **Module 3 · Ledgers** — ebanja (credit) reminders/repayments, MoMo reconciler, expenses, **supplier tab** (what the shop owes, due dates, part payments) | **Working** |
| **Module 4 · Growth** — capital score + offer, URA/EFRIS centre, `*284#` & WhatsApp bot | **Working** |
| **Business shape** — 11 categories × 9 feature modules: essentials locked, add-ons toggled, nav and screens adapt; a kiosk never sees a bench, a salon always does | **Working** |
| **Module 5 · Operations** — service tickets (intake → stages → collected) and the agent's float (opening count, commissions, hand-over variance) | **Working** |
| **Settings** — business profile, business shape, branches, staff PINs, receipt footer, plan, devices (revoke), language & theme | **Working** |
| **Platform guardrail** — subscription lifecycle (trial / active / past due / suspended), maintenance window, announcement banner, SMS-credit balance, renewal by MoMo, crash & sync-conflict reporting | **Working** (console in the next module) |

### Your shop, not ours

Nothing in the product is branded. The header, receipts, WhatsApp receipts, SMS
reminders, purchase orders and escrow links all read the **active business
record**: name, logo, phone, district, TIN, collection account, receipt footer.
A second business in the switcher shows its own logo and its own catalogue, and
neither can see the other — the app ships no shop name at all.

### First run — an empty shop, not a demo

`lib/db/seed/index.ts` exports `FRESH_START_ON_LOAD = false`. The app opens the
way an installed app should: no tenant, no catalogue, no invented customers — the
setup wizard on `/onboarding`, and then only what the owner enters.

A device that still holds the showroom shop from an earlier demo build loses it
**once**, on the first open of this build: `retireSampleShopOnce()` clears the
rows only when *every* business on the device is the sample tenant, drops the
session pointer that named it, and marks the device so it never runs again. A
device with a shop of its own is never touched — not even to delete the sample
sitting beside it. The one-line toast ("Sample shop removed") is the only trace,
because a screen disappearing is not something a person should have to discover.

Turning it back on (`FRESH_START_ON_LOAD = true`) restores the showroom
behaviour — wipe and reseed on every load — for a phone used to demonstrate the
product. The code path is kept and tested in both directions.

### The sample shop (opt-in)

Press *Open a sample shop* on `/onboarding` (or rebuild it from `/settings`):

- **Name:** Sample Shop — deliberately generic, with no phone or TIN, so you can
  see how the UI degrades when a field is empty
- **Branches:** Main counter (KKB), Second counter (NKW), Third counter (WDG)
- **Staff:** Ssemakula Andrew (Owner), Namuli Patricia (Manager),
  Okello Brian and Nakimuli Joan (Cashiers)
- **Catalogue:** 30 SKUs across groceries, hardware, pharmacy, beverages and
  household — Kabuye sugar, posho, Hima cement, iron sheets, Panadol, ORS,
  Mukwano oil, soda crates
- **Customers carrying ebanja:** 7, from Nakato Sarah's food stall to Kato Emmanuel's
  restaurant. Two of them are genuinely late (Mukasa 19 days, Ssempala 30).
- **Rails:** cash, MTN MoMo, Airtel Money, credit, escrow — each with its own
  colour language (MTN yellow, Airtel red)

Every number on screen is computed from IndexedDB at runtime — nothing is
hard-coded in the components.

---

## Folder structure

```
.
├── app/                              # routing only — no business logic
│   ├── layout.tsx                    # fonts, providers, global metadata
│   ├── globals.css                   # design tokens (light / dark / outdoor)
│   ├── manifest.ts                   # PWA manifest
│   ├── page.tsx                      # → /home
│   ├── offline/page.tsx              # service-worker fallback
│   ├── onboarding/page.tsx           # self-service signup (no shell)
│   └── (app)/                        # authenticated shell group
│       ├── layout.tsx                # AppShell
│       ├── home/page.tsx
│       ├── sell/page.tsx
│       ├── stock/page.tsx
│       ├── ledgers/page.tsx
│       ├── growth/page.tsx
│       └── settings/page.tsx
│   ├── choose/page.tsx               # launch chooser: which business opens
│   ├── fresh/page.tsx                # sandbox workspace (separate database)
│
├── components/
│   ├── ui/                           # Shadcn primitives (Radix + CVA)
│   │   ├── avatar.tsx  badge.tsx  button.tsx  card.tsx  dialog.tsx
│   │   ├── dropdown-menu.tsx  input.tsx  progress.tsx  separator.tsx
│   │   └── skeleton.tsx  switch.tsx  tabs.tsx  tooltip.tsx
│   ├── shell/                        # the app chrome (one component per role)
│   │   ├── app-shell.tsx             # responsive frame for every breakpoint
│   │   ├── app-header.tsx            # mobile masthead + desktop top bar
│   │   ├── account-sheet.tsx         # avatar → account, sync, language, drawer actions
│   │   ├── bottom-nav.tsx            # 5-tab bar: four screens + More (< lg)
│   │   ├── side-nav.tsx              # left sidebar (>= lg), same items
│   │   ├── business-switcher.tsx     # business · branch · role dropdown
│   │   ├── permission-gate.tsx       # route-level role door
│   │   ├── sync-indicator.tsx        # sync badge + queue drawer
│   │   ├── language-picker.tsx       # searchable, region-grouped, 10 languages
│   │   ├── user-menu.tsx             # staff, role demo switch, theme
│   │   ├── role-badge.tsx
│   │   ├── brand-mark.tsx
│   │   └── nav-items.ts              # single source of truth for navigation
│   ├── providers/                    # theme, i18n, session, sync, SW
│   └── shared/                       # stat cards, sparklines, section, chips
│
├── features/                         # feature-first modules
│   ├── pos/                          # Module 1 — till, voice, escrow, receipts
│   ├── inventory/                    # Module 2 — master list, stock-in, wastage, POs
│   └── …                             # lib/inventory/ holds units, batches, costing
│   ├── ledgers/                      # Module 3 — ebanja, MoMo reconciler, expenses
│   ├── growth/                       # Module 4 — capital score, URA centre, *284# bot
│   ├── dashboard/                    # Home tab — cashflow, cash-up, alerts
│   ├── workspace/                    # "Choose a business" launch screen (2+ shops)
│   └── settings/                     # business, branches, staff, devices
│
├── locales/                          # one JSON pack per language + the registry
│   ├── languages.ts                  # codes, native names, region, speech tag, coverage
│   ├── en.json  lg.json  sw.json     # English + Luganda complete, Swahili in review
│   └── xog nyn cgg ttj ach lgg kdi   # regional draft / starter packs
│
├── lib/
│   ├── db/
│   │   ├── schema.ts                 # Dexie stores + indexes (mirrors Postgres)
│   │   ├── index.ts                  # typed database singleton
│   │   ├── sync.ts                   # outbox queue + pluggable transport
│   │   ├── mutations.ts              # every write: row + audit + outbox, one txn
│   │   └── seed/
│   │       ├── catalog.ts            # the shop: staff, SKUs, prices, customers
│   │       ├── build.ts              # 30 days of trading, deterministic
│   │       └── index.ts              # idempotent seeding
│   ├── i18n/                         # engine, lazy pack loader, labels hook
│   ├── hooks/                        # live queries per screen
│   ├── domain.ts                     # enums + permission matrix (shared w/ SQL)
│   ├── rbac.ts                       # client UX guard (server is the authority)
│   ├── analytics.ts                  # summaries, series, ebanja state
│   ├── platform/                     # guardrail rules, snapshot, write guard
│   ├── control/                      # console metrics, seed, its own Dexie, repository
│   ├── shifts.ts                     # cash-up maths + variance verdicts
│   ├── pos/                          # voice parser, receipt text, PIN hashing
│   ├── growth/                       # weighted capital score, VAT bands, USSD reducer
│   ├── format.ts                     # UGX, phones, MoMo rails, dates
│   └── utils.ts
│
├── supabase/
│   ├── migrations/
│   │   ├── 0001_init.sql             # enums, 22 tables, indexes, FKs
│   │   ├── 0002_rls.sql              # role helpers, guards, triggers, RLS
│   │   ├── 0003_shifts.sql           # cash-up, variance verdicts
│   │   ├── 0004_pos_escrow.sql       # split tender, escrow release
│   │   ├── 0005_inventory.sql        # movements, batches, purchase orders
│   │   ├── 0006_ledgers.sql          # MoMo matching, ebanja repayments
│   │   └── 0007_growth.sql           # VAT class, EFRIS queue, delivery PINs
│   └── seed.sql                      # Postgres demo tenant
│
├── types/domain.ts                   # row shapes shared by both databases
├── scripts/                          # brand renderer + headless QA
└── public/                           # icons, service worker
```

**Rule of thumb:** `app/` routes, `features/` screens, `components/` chrome,
`lib/` logic. A feature never imports another feature — only `lib/` and
`components/`.

---

## The mark

<p align="center">
  <img src="docs/brand/hax-wordmark.png" alt="hax pos" width="380">
</p>

Lowercase `hax` in sky blue (`#2CA9E1`), monoline with round terminals; a gold
crescent (`#F5C518`) tucked under `ha` that reads as a smile and as the till's
"paid" stamp; `pos` in the same blue, smaller and lighter, sitting in the
lower-right pocket of the `x`. On a home screen it is the same drawing in white
on a blue tile.

It is geometry, not a file someone exported: `scripts/brand-source.mjs` holds the
letters, the smile and the tile, and `npm run brand:assets` renders every surface
from it — the SVG lockups in `public/brand/`, the PNG icon set the browser
installs, the asset in this README, and the inline marks the shop shell and the
Hub draw. Change a curve once and it changes everywhere, at every size.

---

## Design system

The interface is a counter tool, not a website: the app icon's sky blue
(`#2CA9E1`) and gold (`#F5C518`) on cool navy-slate in the dark theme, on paper
white in the light one, hairlines instead of floating cards. It is modelled on
the ledgers Ugandan shopkeepers already keep — every figure sits in a column,
every row is a line in the book.

| Token | Light | Dark |
| --- | --- | --- |
| `--brand` (sky) | `#0B74A8` | `#2CA9E1` |
| `--brand-light` (icons, active tab) | `#0B74A8` | `#38BDF8` |
| `--brand-strong` (hover) | `#09638F` | `#2194C7` |
| `--brand-soft` | `#E8F6FD` | 14% sky over the page |
| `--background` | `#F8F9FA` | `#0B1620` |
| `--card` | `#FFFFFF` | `#122230` |
| `--input` / raised | `#E5E7EB` | `#182C3E` |
| `--ink` | `#111827` | `#F1F5F9` |
| `--muted-foreground` | `#5B6472` | `#94A3B8` |
| `--border` (hairline) | `#E5E7EB` | `#203A50` |
| `--nav` (bottom bar) | `#FFFFFF` | `#0D1B27` |
| `--success` (paid, profit) | `#0B74A8` | `#38BDF8` |
| `--warning` (ebanja, pending) | `#8A6200` | `#F5C518` |
| `--destructive` (overdue, shortage) | `#B91C1C` | `#F87171` |

A filled sky button carries **navy** text in the dark theme (`#07131D`, 7:1) and
**white** in the light theme (`#0B74A8`, 5.1:1). White on `#2CA9E1` is 2.7:1 and
is deliberately not used.

Rules the code follows, so the look does not drift:

- **Flat surfaces.** One primary colour (sky blue) and one warm accent (gold for
  money owed or waiting); red only for loss. No gradients, glows, blur or
  decorative illustration.
- **Rows, not cards.** Structure comes from 1 px `#E5E7EB` hairlines and
  `.hax-list` / `.hax-row`. Nothing nests a card inside a card.
- **Real numbers only.** No sparkline, gauge or ring is drawn unless it is fed
  by store transactions. Empty states are one sentence, in shop language.
- **Inter with tabular numerals** on every price, quantity and phone number, so
  columns line up like a ledger.
- **48 px primary targets** (`h-12`), never hover-only actions; every tap target
  is at least 44 px on the smallest phone.

**Outdoor mode** (`.outdoor` on `<html>`) is a third axis for shopfront
sunlight: pure white paper, pure black text, heavier hairlines. It composes
with light and dark.

Accessibility: AA contrast in every mode, `prefers-reduced-motion` respected,
and colour is never the only signal (sync state, debt status and payment rails
all carry text or iconography).

---

## Localization

Ten languages ship in the box, one JSON file each, loaded **only when chosen**:

| Code | Language | Region | Pack | Speech |
| --- | --- | --- | --- | --- |
| `en` | English | national | 100% | `en-UG` |
| `lg` | Luganda | central | 100% | — |
| `sw` | Kiswahili | national | 16%, review | `sw-KE` |
| `xog` | Lusoga | eastern | 9%, review | — |
| `nyn` | Runyankore | western | 9%, review | — |
| `cgg` | Rukiga | western | 9%, review | — |
| `ttj` | Rutooro | western | 9%, review | — |
| `ach` | Luo (Acholi) | northern | 3%, starter | — |
| `lgg` | Lugbara | West Nile | 2%, starter | — |
| `kdi` | Ŋakarimojong | Karamoja | 2%, starter | — |

`locales/languages.ts` is the registry. **Adding a language is two steps** — a
registry entry and a `locales/<code>.json` — and touches no page component:
navigation, buttons, checkout labels (Ebanja, Kwewola, cash / MoMo / escrow),
receipts, SMS reminders and the `*284#` bot all read keys.

Untranslated keys fall back to English **per key**, so a 9% pack still renders a
complete, never-blank screen — a half-written pack is shippable, which is the
point of shipping ten of them. The picker shows each language's real coverage
so a shopkeeper knows what they are choosing, and the badge is computed from the
files, not typed by hand.

Storage: the choice is written to a cookie (for the next request), to
`localStorage` (instant paint), and to IndexedDB (`businesses.settings.locale`
plus the staff row, with an outbox op) so a phone that has never been online
still opens in the right language. A second tab adopts the change live, and a
pack that cannot be fetched rolls the app back rather than leaving a language
badge over English screens.

**The choice is the language the app uses, everywhere**: labels, button text,
toasts, `aria-label`s, dates and times (`useFormat()`), "2m ago" and "Today",
permission refusals, printed receipts, the ebanja reminder SMS, the escrow
WhatsApp message, the offline page and `<html lang>`.

Dictionary hygiene is machine-checked — `npx tsx scripts/check-i18n.ts` verifies
that the registry, the loaders and the JSON agree, that no pack invents a key,
that every `{placeholder}` survives translation, that the UI only asks for keys
that exist, that no key is dead, that receipts/reminders no longer contain
English literals, and that the coverage shown in the picker is true. It ends
with a coverage table and a `--todo <code>` mode that prints the next 20 keys a
translator should write.

Luganda is shop-floor Luganda, not academic: *Ebanja* (a customer's debt),
*Kwewola* (to take goods on credit), *Ebintu*
(stock), *Amagoba* (profit), *Risiti* (receipt), *Omusolo* (tax). Terms a trader
already says in English (bizinesi, risiti, escrow, EFRIS) stay as they are.
**A native speaker review is part of the launch checklist** for every pack — see
`docs/SCHEMA.md`.

**Two words, and one that is gone.** The interface says **Ebanja** for a
customer's debt, credit balance or unpaid bill, and **Kwewola** for the act of
handing goods over on credit (`Kwewola (credit)` on the checkout tender, *okwewola*
in Luganda). "Kukopa" was the earlier word for both and never appears on screen
again. The data layer keeps the old spelling on purpose — `match_kind =
'kukopa'`, `fn_apply_kukopa_payment()`, `v_kukopa_debtors`, the `{ kind: "kukopa" }`
ledger row in IndexedDB, the `/ledgers` tab id — because those strings are already
in Postgres and in shoppers' offline stores; renaming them would orphan real
balances. `npm run check:all` enforces both halves: no pack may contain the
retired word, and the stored identifiers may not drift.

Voice input follows the reader's language where the device has an engine
(`en-UG`, `sw-KE`), and says so plainly — "no dictation for Lugbara on this
device — type the order" — instead of listening in the wrong language. The
order parser already understands counting words in Luganda, Lusoga, Runyankore,
Rutooro, Swahili and Acholi, so a typed order in any of them still becomes a cart.

Currency is always `UGX 45,000`: whole shillings, comma grouped, no decimals —
including inside translated strings.

---

## Offline & sync

```
 tap ──▶ Dexie write (sync_status = pending) ──▶ outbox row   [one transaction]
                                                      │
                            online? ──no──▶ stays queued, badge shows count
                                 │yes
                                 ▼
                    drainQueue(): oldest first, in order
                                 │
              ┌──────────────────┼───────────────────┐
           ok │               conflict │           error │
       mark synced + row      mark conflict +        retry with
       sync_status=synced     surface in drawer      backoff
```

- Table names in IndexedDB are identical to Postgres, so a row syncs with no
  mapping layer.
- `sales.client_uuid` is unique on the server: a phone that retries a sale
  after a dropped response cannot double-charge.
- `sync_status` is `'pending' | 'synced' | 'conflict'` everywhere — the same
  enum in `lib/domain.ts`, Dexie and Postgres.
- The transport is one function (`lib/db/sync.ts → demoTransport.push`). Point
  it at `supabase.from(op.entity).upsert(op.payload)` and nothing else changes.

---

## Roles & anti-theft

| Capability | Owner | Manager | Cashier |
| --- | :---: | :---: | :---: |
| Sell, take payment | ✅ | ✅ | ✅ |
| See cost prices & margin | ✅ | ✅ | ❌ |
| Void a historical sale | ✅ | ✅ | ❌ (attempt is audited) |
| Give credit (kwewola) | ✅ | ✅ | ✅ |
| Write off a debt | ✅ | ✅ | ❌ |
| See net profit | ✅ | ❌ | ❌ |
| Expenses, MoMo reconciliation | ✅ | ✅ | ❌ |
| URA centre: VAT status, EFRIS queue, tax due | ✅ | ✅ | ❌ |
| Capital score & phone bot (`*284#`) | ✅ | ✅ | ✅ (profit hidden) |
| Staff, settings, audit trail | ✅ | ⚠️ audit read-only | ❌ |

The React layer only *hides* what a role cannot do. Postgres enforces it:
RLS policies per table, a `fn_guard_product_cost` trigger that rejects a
Cashier's cost-price edit, `fn_guard_sale_void` which logs and rejects voids,
and append-only tables that raise `IMMUTABLE_TABLE` on update/delete.

Use the avatar menu → **Switch role** to see the UI re-cut itself (cost prices,
profit and voids disappear).

---

## What is next

Four modules and the Settings tab are live: **Sell**, **Stock**, **Ledgers**,
**Growth**, plus business profile, branches, staff, devices and plan in
**Settings**. The last whole-system pass, its findings and the new
`check:ui` guard are written up in `docs/AUDIT.md`.

The platform half — who operates Hax, what each shop pays, whether the platform
is open — is in the database (`supabase/migrations/0010_platform.sql`) and in the
merchant app as a guardrail: a maintenance strip that pauses sync and the money
rails without stopping the till, a renewal lock that never hides a trader's
books, a subscription card in Settings, and crash / sync-conflict reporting. See
[`docs/PLATFORM.md`](./PLATFORM.md).

Hax is installed, not downloaded: it is a Progressive Web App. Opening the site
once and choosing *Install* (Chrome) or *Share → Add to Home Screen* (Safari) puts
the Hax icon on the home screen, where it opens full-screen and works with no
network — the till, stock and ebanja books already live in the phone's storage.
The manifest, the service worker, the icons and the install strip are covered by
`npm run check:pwa`; the how-to is in [`docs/PWA.md`](./PWA.md).

Categories are no longer seven presets: a shop's category decides which modules it
runs, and the modules decide which panels, fields and screens appear. The whole
contract — eleven shapes, nine modules, the bench, the float, and how to add a
twelfth category — is in [`docs/CATEGORIES.md`](./docs/CATEGORIES.md).

A bar, restaurant, café or lounge runs two catalogues, not one: what it sells
(plates, glasses, bottles) and what it buys (kilos, sacks, crates). Stock Control
opens on **Menu Items** with a second toggle for **Raw Stock**, the till only ever
sees the menu, and adding a dish asks four questions before anything advanced —
sides and a recipe sit behind collapsed toggles, and a dish with neither still
sells. A sale takes the recipe's ingredients off the shelf in the same local
transaction as the receipt. See [`docs/KITCHEN.md`](./KITCHEN.md).

The money side — UGX precision rules, the five rails and their references, how
the offline queue keeps its order and backs off, and how a delivery on account
becomes a payable with transport in its cost — is in
[`docs/LOCAL_COMMERCE.md`](./docs/LOCAL_COMMERCE.md).

Tax is a module of its own: configurable rules per business, category and product
with effective dates; tax computed at the till on sales, reversed on refunds and
claimed on eligible purchases; and a period report (daily, weekly, monthly or
custom) exported as CSV or printed — built from the tax ledger the till wrote,
never re-estimated. Inclusive vs exclusive pricing, zero-rated vs exempt, and the
whole edge-case table are in [`docs/TAX.md`](./docs/TAX.md).

Access control is five roles, not two: owner, store manager, cashier, stock clerk
and auditor, plus per-person exceptions on top of the role. A four-digit PIN —
salted, iterated, never stored in clear, locked after five wrong tries — moves the
shared counter phone from one person to the next, and every session, sale, void,
drawer movement and stock adjustment records who was holding it. A cashier who
tries a discount above the shop's limit gets a manager's PIN prompt, not a dead
button; the approval names both people. The trail is append-only on the phone and
in Postgres. The matrix, the lockout maths, the optional shared-device switch and
the demo PINs are in [`docs/RBAC.md`](./docs/RBAC.md).

**CRM & Marketing** is the online half, and the only part of Hax a customer
touches: a QR code per table, chair, bay or counter that opens a live menu on the
customer's own phone; a welcome card that trades a name and a number for a
one-per-phone reward code; a directory that merges those leads with the credit
book; and an SMS builder that counts its audience, its segments and its credits
before it spends anything. It is sold on Growth and Pro, only an owner and a
manager can open it, and it is fenced so the till, stock, ledgers and shift work
exactly the same with it switched off and the radio down. The gate, the code
alphabet, the 160/153 segment maths, the quiet hours and the STOP rule are in
[`docs/CRM.md`](./CRM.md).

The founder's room is `/control-center` — noindex, unlinked, its own database
(`hax_control`), its own session, and a gate re-checked on every query: platform
overview, tenant directory with an audited owner drawer, health feed, the
maintenance switchboard, field agents and translation review. See
[`docs/CONTROL_CENTER.md`](./CONTROL_CENTER.md).

The integrations that are still simulated have their contracts written down
where they would be swapped in:

- **Sync transport** — `lib/db/sync.ts → demoTransport.push`. Point it at
  `supabase.from(op.entity).upsert(op.payload)` and nothing else changes.
- **USSD gateway** — `lib/growth/ussd.ts` (phone bot) and
  `lib/inventory/gateway.ts` (supplier orders). **`*284#` is a placeholder
  shortcode**: no carrier, no airtime, nothing leaves the phone, and both
  screens are labelled `DEMO`. A real aggregator (Africa's Talking, Yo!
  Payments) posts `sessionId` + `text` to `/ussd`; `press()` already takes that
  `text` and returns a `CON`/`END` string, and `gatewayRequest()` already builds
  the payload — connecting one is a transport swap, not a redesign.
- **Supplier restock** — WhatsApp restock orders are real (`wa.me` with the PO
  text already written); SMS hands the same text to the handset's messaging app
  for a phone with no data. Both record the order with its channel.
- **EFRIS device** — `fn_queue_efris()` in `0007_growth.sql` is the single write
  path; the fake scheduler that moves `submitted → accepted` is the only part
  still missing.
