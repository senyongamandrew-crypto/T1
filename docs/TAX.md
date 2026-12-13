# Tax tracking

A shop in Kampala is asked three things about tax, and usually at the worst
possible moment: *what did I collect this month, what can I claim back, and what
do I owe URA?* This module exists so the answer is already on the phone when the
question arrives — calculated at the till, written to a ledger in the same local
transaction as the sale, and reported from that ledger rather than re-estimated
afterwards.

Three properties do most of the work:

1. **The till never waits.** The calculation is a pure function over integers with
   no clock, no database and no network. Rules are loaded once per session and
   cached in memory, so a 40-line cart costs microseconds — even on a 1 GB Android.
2. **History is immutable.** A rate change is a *new window*, never an edit. A
   March receipt still reports March's rate after July's rule is written, and a
   refund reverses the tax that was actually collected, not the tax the rule would
   charge today.
3. **The report is the ledger.** The screen, the CSV and the printed page are all
   built from `tax_postings`. There is no second query that could disagree.

---

## 1 · The vocabulary

| Term | Meaning here |
| --- | --- |
| **Standard** | Taxable at a rate (18% in Uganda). |
| **Zero-rated** | Taxable, at 0%. Its turnover **counts** in the return, and input tax on it is claimable. |
| **Exempt** | Outside the VAT net. Its turnover does not count as taxable supply, and input tax is not claimable against it. |
| **Inclusive** | The shelf price already contains the tax — the Ugandan retail norm. `tax = gross × rate ÷ (100 + rate)`. |
| **Exclusive** | The entered price is net; the tax is added at the till. `tax = net × rate ÷ 100`. |
| **Scope** | Where a rule applies: the whole business, a category, or one product. |

Zero-rated and exempt both charge nothing, which is exactly why they must not be
one number: a shop that files exempt turnover as 0% taxable under-declares its
taxable sales, and one that files 0% turnover as exempt overstates its exempt
sales. Both end up in the wrong box on the return.

## 2 · Tax rules (`tax_rules`)

A rule is *(scope, class, rate, basis, window)*:

- `scope` ∈ `business` | `category` | `product`; `scope_id` is null for the
  business default and the category/product id otherwise.
- `effective_from` / `effective_to` are **local dates, inclusive on both ends**.
- `rate` is a percentage; `standard` is the only class that may carry one, and
  the database refuses a non-standard rule with a rate.

**Resolution order is product → category → business.** Within a scope, the most
recently started live rule wins; ties break on id, so two devices resolving the
same sale get the same answer regardless of array order.

**Changing a rate** (`createTaxRule`) closes the rule it supersedes the day
*before* the new one starts. Back-dating over a window the shop already traded in
is refused (`conflict`) rather than silently re-rating history. Ending a rule
closes its window; the row is never deleted, because postings point at it.

### A shop that has configured nothing

The engine has a standalone default of standard 18% inclusive (right for a quote).
The till does **not** use it blindly: `lib/tax/apply.ts` decides.

- **No rules at all** → the product's own `tax_rate` / `vat_class`, priced
  inclusive. This is the behaviour the till had before this module, so shipping it
  changes no existing bill.
- **Rules exist but none covers the line** → the product's own rate again. Adding
  one category rule cannot silently re-rate the whole catalogue.

This is why a duka that has never registered for VAT does not wake up one morning
charging 18%.

## 3 · The tax ledger (`tax_postings`)

One row **per class/rate per transaction**, never per item. A 40-line receipt with
18% VAT on all of it writes a single row.

| Field | Meaning |
| --- | --- |
| `direction` | `output` (collected from customers) or `input` (paid on eligible purchases). |
| `net` / `tax` / `gross` | Turnover excluding tax, the tax, and what moved. `gross = net + tax` is a database CHECK. |
| `period` | Local `YYYY-MM`, denormalised so a period report is an index range. |
| `source_type` / `source_id` | `sale`, `refund`, `purchase`, `expense`, `adjustment` → the document that caused it. |
| `rule_id` | The rule that priced it, when one rule owns the whole row. |

Postings are written **inside** the sale's existing `db.transaction`, so a sale and
its tax either both exist or neither does. A parked (held) sale writes none:
held goods are not a taxable supply yet.

### Sales, refunds, credit notes

- **Sale** → `output` rows at the sale's own moment (`sale_at`, not the write
  time), so a bill rung up at 23:58 belongs to that day even if the row lands at
  00:02.
- **Refund / credit note** → `reverseSaleTax(saleId)` reads the **sale's own
  postings** and writes the same rows with the sign flipped, under `source_type:
  refund`. It never consults today's rules. The period nets out with no separate
  reversal document that could be posted twice. (The tax half of a return is
  implemented and covered by `check:tax`; the counter-side returns screen is a
  separate change, because no returns or voids flow existed before this one.)
- **Eligible purchases** → receiving a delivery with *"supplier charged VAT"*
  ticked posts `input` tax on the VAT-inclusive total (18/118). Only where the
  shop holds the document: the flag is per delivery and off by default, because
  inventing 18% on a smallholder's delivery would overstate the claim.
- **Expenses** → `recordInputTax({ source_type: "expense" })` for the same reason.
  A zero-value purchase writes nothing at all.

## 4 · The receipt and the line snapshot

Every `sale_items` row stores what it was actually charged:
`tax_class`, `tax_rate`, `tax_basis`, `tax_amount`, `net_amount`, `tax_rule_id`.
`line_total` stays the gross the customer paid, so
`line_total = net_amount + tax_amount` holds for inclusive lines (checked in SQL,
relaxed only for an exclusive line where the tax is added on top).

The receipt prints:

```
Subtotal                          32,000
VAT included                       4,881
Net (excl. tax)                   27,119
Total                             32,000
```

and for an exclusive line, `VAT 18%` is printed under the line itself and the
total tax switches to **VAT added** — a customer must never see a price and a
total that do not match with no explanation between them.

## 5 · Reporting (`lib/tax/report.ts`, `lib/tax/print.ts`)

The Growth → Tax tab opens with the report:

- **Periods**: today, this week (Monday start), this month, this quarter, or any
  custom range. All boundaries are **local** — Kampala is UTC+3, so a sale at 00:30
  on 1 March is a March sale and a rule starting 1 March applies to it.
- **Figures**: taxable / zero-rated / exempt turnover, gross sales, output tax,
  refunds (shown separately *and* netted), input tax recoverable, net payable.
  A negative net payable means URA owes the shop a credit, and the panel says so.
- **By rate**: one line per class and rate — the block an accountant reads first.
- **Export**: CSV (`hax-tax-<shop>-<period>.csv`, UTF-8 with a BOM so Excel does
  not mangle the shop name, whole shillings, pence-free) and a printable A4 page.
  Both are built from the same `TaxSummary` the screen shows.

### Permissions

| Who | Sees | Does |
| --- | --- | --- |
| Cashier | the tax lines on a receipt | nothing else |
| Manager | the report's numbers (`report.view`) | no configuration, no export |
| Owner | everything | configure rules (`tax.configure`), export/print (`tax.export`) |

`tax.view` gates the Growth tab. The two new permissions are owner-only, and both
rule changes and refund reversals land in `audit_logs` (`tax_rule_change`,
`refund`) with before/after state.

## 6 · Storage

- Postgres: `supabase/migrations/0014_tax.sql` — `tax_rules`, `tax_postings` (RLS
  on both, one open window per scope, `gross = net + tax`, a unique row per
  class/rate/direction per document), plus the snapshot columns on `sale_items`.
- IndexedDB: Dexie **v11**, purely additive. `STORES_V10` is frozen so a v10 phone
  is upgraded exactly once; a shop that never opens the tax tab simply has two
  empty tables.

## 7 · Where the code lives

| File | What it is |
| --- | --- |
| `lib/tax/engine.ts` | Pure: resolution, arithmetic, period ranges, posting summaries. No imports from the DB. |
| `lib/tax/apply.ts` | Pure: pricing a basket, the no-configuration fallback, posting aggregation. |
| `lib/tax/report.ts` | Pure: CSV cells, the report file, labels. |
| `lib/tax/print.ts` | Browser-only: the printable page and the CSV download. |
| `lib/db/tax.ts` | Rules CRUD + cache, posting builders, refund reversal, input tax, period queries. |
| `lib/db/pos.ts` | Calls `loadTaxRules` + `lineTax` + `buildTaxPostings` inside the sale transaction. |
| `lib/db/purchasing.ts` | Posts input tax for a delivery the supplier charged VAT on. |
| `features/growth/tax-report-panel.tsx` | The report: periods, totals, export. |
| `features/growth/tax-rules-panel.tsx` | The configuration: list, add, end, one-tap default. |

## 8 · Edge cases, decided and written down

| Case | Decision |
| --- | --- |
| Rounding | Per **line**, not per basket: the line is what a refund, a credit note and a stock return operate on. `333 × 3` and `1,000` therefore differ by a shilling — deliberately. |
| Rate change mid-month | Legal and normal: windows are dates, and each sale stores the rule it used. The month's report groups by rate. |
| Back-dated rule | Refused if it would overwrite a window the shop already traded in. End the old rule first, or start the new one later. |
| Non-standard class with a rate | The class wins: zero-rated and exempt charge nothing. The database refuses the combination outright. |
| Discounts | Tax is computed on the **discounted** line total — the customer cannot be taxed on money they did not pay. |
| Parked sale | No postings until it completes. |
| Voided sale | Reversed with negative postings (`refund`), never deleted. |
| Refund in a later month | Posted in the month the money moved, at the original rate. The original month is never edited. |
| No rules, product rate 0 | No tax. The shop is not silently registered. |
| Input tax with no document | Not claimed. The flag is explicit per delivery. |
| Zero-value transaction | No posting rows (an empty row would overstate input tax). |
| Timezone | Everything local. `toDay()` uses local date parts, never `toISOString().slice(0,10)`. |

## 9 · Verifying it

```bash
npm test                 # 11 tax tests: arithmetic, resolution, postings, storage
npm run check:tax        # end-to-end: sale → ledger → refund → input tax → CSV
npm run check:all        # the whole gate, including the above
```

`check:tax` rings up real sales on a real (fake) IndexedDB and asserts the things
that would otherwise be discovered by an accountant: the line snapshot adds up,
the postings equal the sale's `tax_total`, a refund reverses exactly what was
collected, input tax reaches the same net-payable figure, a cashier cannot
configure tax, and every rule change is in the audit trail.
