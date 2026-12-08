# Hax — Business OS for Ugandan MSMEs

An offline-first operating system for the Ugandan shop counter: retail shops,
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

No backend, no env vars, no sign-up: the app seeds "Kampala Central General
Traders" into IndexedDB on first open, then works entirely offline.

```bash
npm run build          # production build (all routes prerendered)
npm run typecheck      # tsc --noEmit
npx tsx scripts/check-db.ts     # seeds a fake IndexedDB and drains the sync queue
npx tsx scripts/check-seed.ts   # asserts the demo ledger balances
```

Database (optional, needs a Postgres 15+):

```bash
for f in supabase/migrations/000*.sql; do psql "$DATABASE_URL" -f "$f"; done
psql "$DATABASE_URL" -f supabase/seed.sql
```

---

## What is in the box

| Area | State |
| --- | --- |
| App shell (mobile header, 5-tab bar, desktop sidebar) | **Working** |
| Theme system: light / dark / system + Outdoor contrast | **Working** |
| Language switcher: English ↔ Luganda, persisted | **Working** |
| Offline sync badge, queue drawer, conflict state | **Working** (simulated transport) |
| Role switching + permission gating (Owner/Manager/Cashier) | **Working** |
| Demo data: 3 branches, 30 products, 30 days of trading | **Working** |
| PostgreSQL schema + RLS + triggers | **Written and parse-verified** |
| **Module 1 · Sell** — cart, voice entry, split tender, escrow, receipts | **Working** |
| **Module 2 · Stock** — master list, stock-in, wastage, supplier orders | **Working** |
| **Module 3 · Ledgers** — kukopa reminders/repayments, MoMo reconciler, expenses | **Working** |
| **Module 4 · Growth** — capital score + offer, URA/EFRIS centre, `*284#` & WhatsApp bot | **Working** |
| Settings tab | Preview shell, still to be commanded |

### The demo shop

**Kampala Central General Traders**, Shop 14, Kikuubo Lane:

- **Branches:** Kikuubo Main (KKB), Nakawa Market (NKW), Wandegeya Kikoni (WDG)
- **Staff:** Ssemakula Andrew (Owner), Namuli Patricia (Manager),
  Okello Brian and Nakimuli Joan (Cashiers)
- **Catalogue:** 30 SKUs across groceries, hardware, pharmacy, beverages and
  household — Kabuye sugar, posho, Hima cement, iron sheets, Panadol, ORS,
  Mukwano oil, soda crates
- **Customers on kukopa:** 7, from Nakato Sarah's food stall to Kato Emmanuel's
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
│   └── (app)/                        # authenticated shell group
│       ├── layout.tsx                # AppShell
│       ├── home/page.tsx
│       ├── sell/page.tsx
│       ├── stock/page.tsx
│       ├── ledgers/page.tsx
│       ├── growth/page.tsx
│       └── settings/page.tsx
│
├── components/
│   ├── ui/                           # Shadcn primitives (Radix + CVA)
│   │   ├── avatar.tsx  badge.tsx  button.tsx  card.tsx  dialog.tsx
│   │   ├── dropdown-menu.tsx  input.tsx  progress.tsx  separator.tsx
│   │   └── skeleton.tsx  switch.tsx  tabs.tsx  tooltip.tsx
│   ├── shell/                        # the app chrome (one component per role)
│   │   ├── app-shell.tsx             # responsive frame for every breakpoint
│   │   ├── app-header.tsx            # mobile masthead + desktop top bar
│   │   ├── bottom-nav.tsx            # fixed 5-tab bar (< lg)
│   │   ├── side-nav.tsx              # left sidebar (>= lg), same items
│   │   ├── branch-switcher.tsx       # business · branch · role dropdown
│   │   ├── sync-indicator.tsx        # sync badge + queue drawer
│   │   ├── language-switcher.tsx     # EN | LG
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
│   ├── ledgers/                      # Module 3 — kukopa, MoMo reconciler, expenses
│   ├── growth/                       # Module 4 — capital score, URA centre, *284# bot
│   ├── dashboard/                    # Home tab — cashflow, cash-up, alerts
│   └── settings/                     # business, branches, staff, devices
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
│   ├── i18n/                         # typed dictionaries: en.ts, lg.ts
│   ├── hooks/                        # live queries per screen
│   ├── domain.ts                     # enums + permission matrix (shared w/ SQL)
│   ├── rbac.ts                       # client UX guard (server is the authority)
│   ├── analytics.ts                  # summaries, series, kukopa state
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
│   │   ├── 0006_ledgers.sql          # MoMo matching, kukopa repayments
│   │   └── 0007_growth.sql           # VAT class, EFRIS queue, delivery PINs
│   └── seed.sql                      # Postgres demo tenant
│
├── types/domain.ts                   # row shapes shared by both databases
├── scripts/                          # icon renderer + headless QA
└── public/                           # icons, service worker
```

**Rule of thumb:** `app/` routes, `features/` screens, `components/` chrome,
`lib/` logic. A feature never imports another feature — only `lib/` and
`components/`.

---

## Design system

Brand is Ugandan gold (`#F5B41E`) on an ink base (`#0E1317`) — the flag, without
the cliché. In light mode primary actions are ink (maximum contrast on paper);
in dark mode they flip to gold. Money is always `Space Grotesk` with tabular
numerals so digits never jitter as amounts change.

| Token | Light | Dark |
| --- | --- | --- |
| `--brand` | `#F5B41E` | `#F8C43A` |
| `--background` | `#FBFAF7` | `#0A0D10` |
| `--card` | `#FFFFFF` | `#11161B` |
| `--ink` | `#0E1317` | `#F2EDE4` |
| `--success` (money in) | `#0F7C58` | `#2FA97C` |
| `--warning` (kukopa due) | `#A15C00` | `#F0A93B` |
| `--destructive` (void, loss) | `#BC3D2E` | `#E4645A` |

**Outdoor mode** (`.outdoor` on `<html>`) is a third axis for shopfront
sunlight: pure white paper, pure black text, thicker borders. It composes with
light and dark.

Accessibility: 44 px primary controls, 16 px minimum body text on mobile,
AA contrast in every mode, `prefers-reduced-motion` respected, and colour is
never the only signal (sync state, debt status and payment rails all carry text
or iconography).

---

## Localization

Two typed dictionaries — `lib/i18n/en.ts` and `lib/i18n/lg.ts` — with a shared
key type, so **a missing Luganda string is a compile error**, not a silent
English fallback. ~680 keys cover navigation, sync states, payments, kukopa,
tax, EFRIS and the phone bot.

Luganda is shop-floor Luganda, not academic: *Kukopa* (credit), *Ebintu*
(stock), *Emyaka*→*Amagoba* (profit), *Risiti* (receipt), *Omusolo* (tax).
Terms a trader already says in English (bizinesi, risiti, escrow, EFRIS) stay
as they are. **A native speaker review is part of the launch checklist** — see
`docs/SCHEMA.md`.

Currency is always `UGX 45,000`: whole shillings, comma grouped, no decimals.
Phones normalise to `+256` but display as `0772 345 678`.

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
| Give credit (kukopa) | ✅ | ✅ | ✅ |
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

Four modules are live: **Sell**, **Stock**, **Ledgers** and **Growth**. The
Settings tab is still a preview shell and will be built on command (business
profile, branches, staff and roles, devices and sync).

The integrations that are still simulated have their contracts written down
where they would be swapped in:

- **Sync transport** — `lib/db/sync.ts → demoTransport.push`. Point it at
  `supabase.from(op.entity).upsert(op.payload)` and nothing else changes.
- **USSD gateway** — `lib/growth/ussd.ts`. A real aggregator (Africa's Talking,
  Yo! Payments) posts `sessionId` + `text` and expects a `CON`/`END` string;
  `press()` already takes that `text` and returns that string.
- **EFRIS device** — `fn_queue_efris()` in `0007_growth.sql` is the single write
  path; the fake scheduler that moves `submitted → accepted` is the only part
  still missing.
