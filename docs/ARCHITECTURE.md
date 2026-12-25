# Architecture notes

Why the code is shaped this way, and what to keep true as modules land.

---

## 1. Rendering & data flow

Hax is a client-rendered app shell with static routes.

```
Next.js App Router (all routes prerendered)
   └── <AppProviders>            theme · i18n · session · sync · toasts
         └── AppShell            sidebar (≥lg) / masthead + bottom tabs (<lg)
               └── feature screen
                     └── useLiveQuery(...)  ──▶ Dexie  ──▶ IndexedDB
```

No server round-trip is required to render anything. That is deliberate: the
first paint must not depend on a network the shop does not have. `SessionProvider`
seeds IndexedDB on mount; every screen reads through `useLiveQuery`, so a write
anywhere re-renders everywhere.

The only server components are route files that export metadata. Anything with
state is a client component inside `features/`.

---

## 2. Feature-first boundaries

```
features/pos/          Module 1 — till, voice entry, split tender, escrow, receipts
features/inventory/    Module 2 — master list, stock-in, wastage, supplier orders
features/ledgers/      Module 3 — ebanja debtors, MoMo reconciler, expenses
components/platform/   Guardrail UI — maintenance, renewal lock, banners
lib/platform/          Guardrail rules (pure) + the synchronous write guard
features/growth/       owner insights (reads across modules)
features/dashboard/    Home tab — cashflow, quick actions, cash-up, alerts
features/settings/     business, branches, staff, devices
```

Rules:

1. **A feature never imports another feature.** Composition happens in a page.
   `features/ledgers/ledgers-screen.tsx` composes its own three tabs (ebanja,
   MoMo, expenses); escrow lives in `features/pos/` where the sale happens.
2. **Shared logic goes to `lib/`**, shared chrome to `components/`. Write
   paths live in `lib/db/mutations.ts` — one transaction each, always row +
   audit row + outbox row together.
3. **A screen owns its queries.** Hooks in `lib/hooks/*` are per-screen read
   models, not a global store. There is no Redux, and there should not be:
   IndexedDB *is* the store, and Dexie already notifies subscribers.

### Feature gates

The trade preset (Step 1) decides which modules exist; the owner's switches
(Step 2) decide which of them this shop actually uses. A screen asks the
question in one line and renders nothing when the answer is no:

```tsx
const weigh = useFeature("weight_selling");
{weigh ? <BaseUnitSelect /> : null}
```

`useFeature()` is the only reader of `business.settings.featureConfig` in UI
code; it answers through `isFeatureEnabled()`, so a plan entitlement subtracts
from the owner's choices in exactly one place. Turning a feature off is a **UI
change only** — no product, batch, ticket, shift, credit row or sale is
deleted, and the stored rows come back when the switch does.

Where each switch lands on the sales floor (and where it cannot yet):

| Feature | Surface it gates |
| --- | --- |
| `barcode_scanning` | Till scan button + scan dialog; the ScanLine button on the product grid (typed search still matches a barcode) |
| `multi_pack_units` | Pack chips under a product card; the package ladder + packaging shapes in the product form (a new product starts with one unit, an existing ladder is never trimmed) |
| `weight_selling` | g/ml as a base unit and the weight ladder in the product form |
| `expiry_tracking` | Expiry/batch on the product form and in stock intake, the "tracks expiry" toggle, the expiring filter, the expiring KPI and batch health |
| `customer_credit_tabs` | The Pay Later tender and the customer name/phone block at checkout |
| `fast_pin_switch` | The cashier-switch button (the PIN lock screen itself is security, not a feature) |
| `float_shift_tracking` | The compact float panel beside the till and the float tab in Operations |
| `service_tickets` | The tickets tab in Operations and the "sells a service" flag on a product |
| `commission_tracking` | The agent-commission field in the float panel |
| `prep_waste_logs` | The prep/spoilage entry point on Stock. Row-level loss write-off stays — it is core stock control |
| `serving_price_tiers` | The "serving condition prices" section of the product form (warm / cold / bar, each priced per base piece) and the Shelf / Cold / Bar chips on drink cards; a chosen chip becomes a cart line of one base piece. Off, the chips vanish and the stored price list is left untouched |
| `crate_deposits` | The refundable-empty field on the product form, the deposit line in the cart and on the bill, the held rows written with the sale, and the Empties sheet in the till header where the deposit is refunded |
| `tester_tracking` | The "Open as tester" action on a stock row (one sealed piece, manager PIN, PAO), and the Active Testers board in Operations with its one-tap Empty / Damaged close |
| `shelf_locations` | The bin badge on the stock row and the till card, the Shelves button on Stock that opens the Shelf Map (bins, bulk placement, shelf counts, the refill strip and the printable talker) |
| `warranty_records` | The warranty serial block at checkout (one IMEI per unit, refused without it), the IMEI/phone lookup with claim logging, the "Warranty" button in the till header, the Warranty tab in Operations, and the policy select on the product form |
| `trade_ins` | The "Trade-in" button in the till header and the Trade-ins tab in Operations (quote → accept with a manager's PIN → used unit at appraised cost), the trade-in credit row at checkout, and the condition field on the product form |
| `core_exchange_ledger` | The "Requires core exchange" panel on the product form (value, window, condition notes), the refundable core line in the cart and on the bill (`core_total`), and the Cores tab in Operations — the pending returns board with one-tap return (refund out of the drawer, part into Scrap / Rebuild) and a manager-PIN forfeiture that recognises income |
| `metered_services` | The Print calculator in the till header (page count, colour, duplex, A4/A3, the live tier/floor/rounding breakdown, added to the cart as its own line), the Timed sessions board in the till and in Operations (start / pause / resume / stop with a clock derived from timestamps, Add to bill, manager-PIN write-off), and Settings → Per-page & per-minute pricing (rates, breaks, floor, rounding step, consumables) |
| `table_tabs`, `imei_serial_tracking`, `lot_grading_cogs`, `vehicle_compatibility` | No dedicated surface exists yet; the switch is stored and the presets seed it, so a shop that turns it on is not shown a half-built control. These are queued as screens, not faked as fields |

`scripts/check-features.ts` asserts the table above by name: every listed gate
must contain `useFeature("<key>")` in that file, and no gated screen may read
`featureConfig` directly.

---

## 3. The offline layer

`lib/db/schema.ts` is the contract. Every store declares exactly the indexes the
UI filters on, because scanning 5,000 products on a 1 GB phone is not free.

Writes follow one pattern — **row + outbox row in the same Dexie transaction**:

```ts
await db.transaction("rw", db.sales, db.outbox, async () => {
  await db.sales.put({ ...sale, sync_status: "pending" });
  await db.outbox.add({ id: opId, entity: "sales", entity_id: sale.id, op: "upsert", ... });
});
```

`drainQueue()` replays oldest-first and stops at the first hard failure so
ordering is preserved: a sale must reach the server before the stock movement it
caused. Conflicts are *kept*, not swallowed — they surface in the sync drawer
until a human decides which version matches the cash drawer.

The transport is a single object:

```ts
export const demoTransport: Transport = { async push(op) { ... } };
```

Swapping it for Supabase is a ~15-line change; retries, backoff, conflict
marking and the UI all keep working.

---

## 4. Session, tenancy, roles and the demo switch

`SessionProvider` holds the tenant context — every business this device may
open, the active business, its branches, the active branch, the team, the
current staff row and the role — and persists it to IndexedDB `meta`, so a
reload (or an offline week) restores exactly the shop and till the user left.

It exposes two hooks:

* `useSession()` — `businesses, business, hasBusiness, branches, branch,
  staffList, staff, role, switchBusiness, setBranch, refresh, can, ready`.
* `useTenantScope()` — `{ businessId, branchId }`, the two keys every data hook
  needs. Screens never reach for "the first business in the database".

`hasBusiness === false` is a first-class state: the app shell redirects to
`/onboarding`, and the wizard's four steps create the tenant in one transaction.
The seeded sample shop is opt-in, so no demo branding can leak into a real shop. See
[`MULTI_TENANT.md`](./MULTI_TENANT.md).

Role switching is a **demo affordance** (there is no auth backend yet). It is
honest about it in the UI, and it exercises the real permission matrix from
`lib/domain.ts`. When auth lands, `role` comes from the JWT and the switch is
deleted — nothing else changes, because every consumer already asks
`can("sale.void")` rather than checking `role === "owner"` inline.

**Client RBAC is UX only.** The server's RLS policies and triggers are the
authority; see `docs/SCHEMA.md`.

---

## 5. Theme system

Two independent axes on `<html>`:

| Axis | Mechanism | Values |
| --- | --- | --- |
| Appearance | `class="dark"` via `next-themes` | light · dark · system |
| Contrast | `class="outdoor"` via `OutdoorProvider` | on · off |

All colour lives in CSS custom properties in `app/globals.css`, consumed by
Tailwind (`bg-card`, `text-muted-foreground`, `bg-brand`). Components never
hard-code hex values — the only exceptions are fixed brand accents on the
payment-rail chips, where MTN yellow and Airtel red are trademarks.

Because tokens are HSL triples, opacity modifiers work everywhere
(`bg-success/12`), which is how the entire "quiet badge" language is built.

---

## 6. i18n

Three layers, each with one job:

1. **`locales/languages.ts`** — the registry: code, English and native name,
   region, Intl tag, speech tag (or `null`), review status, key count. The
   picker, the region grouping, the coverage badge and the voice mapping are
   all derived from it. No component knows a language's name.
2. **`locales/<code>.json`** — one flat JSON object per language, `en` being the
   reference. Packs are `import()`ed on demand by `lib/i18n/dictionaries.ts`
   and cached in `localStorage` (`hax_pack:<code>`) so the second launch is
   instant and the first launch offline still works once seeded.
3. **`lib/i18n/index.ts`** — `translate(key, vars, pack)` resolves
   pack → English → key, and interpolates `{count}`. TypeScript still types the
   key against `en.json`, so `t("nav.sell")` cannot be spelled wrong; a
   *missing translation* is a runtime fallback rather than a compile error,
   which is what makes partial packs shippable.

Two consequences worth stating:

- **Adding a language touches no page component.** A registry entry plus a JSON
  file is the whole change; every screen already reads keys. The only places
  that know about specific languages are the voice mapping (a BCP-47 tag per
  language) and `REMINDER_LANGUAGES`, the packs whose SMS copy is reviewed
  enough to send.
- **Nothing is blank.** A key that a pack has not translated renders the English
  sentence, not `t(nav.sell)` and not an empty string — verified per key by
  `scripts/check-i18n.ts`.

Vocabulary that is not prose — payment rails, expense categories, stock movement
types, roles — lives in `lib/domain.ts` as key maps (`PAYMENT_LABEL_KEY`,
`EXPENSE_LABEL_KEY`, …) and is read through `useLabels()`, so receipts, chips,
selects and CSV exports cannot drift apart. `PAYMENT_META` keeps the colour and
nothing else.

Number/date formatting stays in `lib/format.ts` (UGX, phone normalisation, MoMo
rail detection from prefix) rather than in the dictionary, because currency
rules are not language rules — but the *locale* of those formatters follows the
choice: components call `useFormat()` (which passes `intlLocale` and translates
"just now"/"Today"), and only non-component code passes a locale explicitly.

The choice is persisted three ways: cookie (next request), `localStorage`
(instant paint) and IndexedDB (`businesses.settings.locale` + the staff row,
through the outbox) so an offline phone opens in the right language. Switching
is optimistic, rolls back if the pack cannot be loaded, and is adopted by other
tabs through the `storage` event; `check-i18n.ts` asserts that all three stores
are still written, that dates go through the hook and that refusals
(`denialKey`) are never English literals.

---

## 7. Performance budget

The target device is a 1–2 GB Android on 3G.

- No charting library: sparklines and bars are CSS/SVG (`components/shared/sparkbars.tsx`).
- No icon font: `lucide-react` tree-shakes to the icons used.
- No data library on the server; Dexie live queries replace fetch waterfalls.
- Fonts are two variable WOFF2 files via `@fontsource` (self-hosted, no Google
  Fonts request), subset by the browser.
- Route JS is 7–11 kB per tab on top of a 103 kB shared baseline.
- The service worker caches the shell only; **data is never cached there** — it
  lives in IndexedDB where the app can reason about it.

---

## 8. QA scripts (no browser needed)

| Script | What it proves |
| --- | --- |
| `scripts/check-seed.ts` | 750+ sales, unique ids, referential integrity, `total = subtotal − discount`, every customer's running balance equals the sum of their entries |
| `scripts/check-credit.ts` | ebanja balances, overdue split, 30-day revenue vs COGS vs opex |
| `scripts/check-branches.ts` | per-branch sales, low stock and stock value |
| `scripts/check-inventory.ts` | weighted average cost, FEFO batches, mandatory write-off reason, pack-level ordering and write-offs, PO message, transport adapter and the demo `*284#` session |
| `scripts/check-ledgers.ts` | SMS parsing across telco formats, matching, personal-transfer exclusion, reminders, repayments |
| `scripts/check-growth.ts` | VAT inside vs on top of the price, presumptive bands, weighted score vs offer, the whole `*284#` tree, PIN lockout, and the three audited writes |
| `scripts/check-tenancy.ts` | every store carries `business_id` (+ `branch_id` where transaction), two tenants coexist without leaking products/sales/customers/audit/outbox, roles nest Cashier ⊆ Manager ⊆ Owner, `TAB_ACCESS` is valid, every SQL table has RLS, `my_businesses()` / `create_business()` / tenant guard exist, subscriptions are append-only, and no demo name/phone appears in UI source |
| `scripts/check-i18n.ts` | registry ↔ loaders ↔ JSON agree, no invented keys, `{placeholder}` parity, no dead keys, no hardcoded receipt/reminder English, coverage badge is truthful, and `--todo <code>` prints the next keys to translate |
| `scripts/check-db.ts` | seeds a real (fake) IndexedDB, runs every query shape the UI uses, then drains the sync queue and asserts the conflict survives — and that it left a health report for the platform |
| `scripts/check-platform.ts` | the governance surface: 5 tables, 7 enums, one policy per verb that only a platform helper can satisfy, the Dexie mirrors, all 20 guarded write paths, and a live run proving a suspended shop cannot sell/expense/repay/receive/edit while a maintenance window still takes an emergency cash sale |
| `scripts/brand-source.mjs` · `brand-assets.mjs` | the wordmark, smile and tile as geometry — and the only thing that draws them: SVG, the PNG icon set, the React mark and the Hub tile all come from it |

These exist because the interesting failures in an offline app are data
failures, and they reproduce faster in Node than in a browser.

---

## 9. Decisions log

| Decision | Why |
| --- | --- |
| Money as `bigint` whole shillings | UGX has no practical minor unit; floats lose shillings over a month of trading |
| Snapshot cost/price on `sale_items` | margins must survive a price change |
| Append-only financial tables | a shop that can edit its own history cannot be audited, and cannot reconcile cash |
| Per-branch `reorder_level` on `stock_levels` | a Nakawa stall does not reorder a Kikuubo warehouse quantity |
| `client_uuid` for idempotency | the classic offline bug is a double-charged retry |
| `document_sequences` with no client policy | receipt numbers are a fraud surface |
| Soft deletes everywhere | voided/archived rows must still reconcile against cash |
| `business_id` on every row, `branch_id` on every transaction | one phone holds several shops; a query that forgets the tenant key is the bug this product cannot afford |
| No automatic demo tenant | the user's own business name must be the only branding they ever see; sample data is a deliberate choice |
| Plan limits as a trigger, not a UI check | an offline client can be stale for a week; the server decides what the plan allows |
| Cash-up variance recomputed from payments, never trusted from the client | a rooted phone cannot report a clean drawer |
| Simulated sync transport | proves the queue without pretending a backend exists |
| Luganda typed, not optional | a half-translated app is worse than an English one |
| VAT computed as 18/118 of the shelf price | Ugandan VAT is inclusive; charging 18% on top overstates the liability by a fifth of the tax |
| `products.vat_class` as an explicit enum | "0% tax" means exempt *or* zero-rated, and only one of them keeps the input credit |
| Capital score is pure and explainable | a shop must be able to see which of five inputs moved and why, or the offer is just a rumour |
| The offer is capped at half a month's takings | a high score on a thin till is still a repayment risk |
| Delivery PIN stored as a bcrypt hash | the PIN authorises a courier; the database should not be able to leak it |
