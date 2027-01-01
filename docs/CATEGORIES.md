# Categories, modules and the bench

Hax started as seven presets: a kiosk, a pharmacy, a hardware shop, a boutique,
a wholesaler, an agro-vet, an eatery. Each one flipped four booleans — track
expiry, track batches, track variants, sell bulk — and that was the whole of
"adapting to the business".

That was enough to hide a form field. It was not enough for a salon that sells
braids **and** shampoo, a workshop that holds a customer's phone for a week, or a
mobile-money agent whose day ends when the float is counted. Those are not
settings on a retail counter; they are different records.

This is what replaced the seven.

---

## 1 · Three layers, one direction

```
        business_category (11)          what kind of shop this is
                 │
                 ▼
             modules (9)              which panels the counter runs
                 │
                 ▼
   presets · nav · screens · writes   what anyone actually sees
```

The arrow only points down. A module never decides a category, and a screen never
decides a module. `lib/categories/registry.ts` is the only place the mapping
lives, and `scripts/check-categories.ts` is what keeps it true.

| Layer | File | Rule |
| --- | --- | --- |
| Category union | `types/domain.ts` → `BUSINESS_CATEGORIES` | **one** definition; everything else imports it |
| Module ids | `lib/categories/modules.ts` → `MODULE_IDS`, `MODULES` | each id carries a label and hint key, nothing else |
| Profile | `lib/categories/registry.ts` → `CATEGORY_PROFILES` | essentials (locked) + add-ons (owner-toggle) + a starter catalogue |
| Resolution | `resolveModules(code, settings)` | `MODULE_IDS ∩ (essentials ∪ allowed addons)` |
| Legacy bridge | `presetsFromModules()` / `presetsFor()` | the four booleans are *derived*, never a second opinion |

### Essential vs add-on

- **Essential** — the shape cannot work without it. A pharmacy without batches
  cannot answer "which box does this strip expire in?"; a salon without tickets
  has nowhere to write "Aisha's braids, deposit 10k, ready Friday". Essentials
  are shown locked in Settings, not hidden, so the owner can see what they are
  paying for in complexity.
- **Add-on** — useful, not constitutive. A kiosk may sell by the piece *and* by
  the sack (`bulk_to_unit`); a boutique may or may not grade its bales.

Adding a module the category does not offer is **ignored**, not honoured. That is
what stops a stale settings blob from a hybrid shop lighting up a kiosk's screen
with a float panel it has no money for.

---

## 2 · The eleven

| Code | Reads as | Essentials (locked) | Add-ons (owner's choice) | Counter |
| --- | --- | --- | --- | --- |
| `retail` | Kiosk / shop | — | batches, expiry, variants, bulk_to_unit, contractor_credit | goods |
| `pharmacy` | Pharmacy | batches, expiry | variants, bulk_to_unit, contractor_credit | goods |
| `hardware` | Hardware & building | bulk_to_unit | batches, variants, contractor_credit | goods |
| `boutique` | Boutique & thrift | variants | grading, batches, expiry | goods |
| `wholesale` | Wholesale | bulk_to_unit | batches, expiry, contractor_credit | goods |
| `agro_inputs` | Agro-vet | batches, expiry, bulk_to_unit | variants, contractor_credit | goods |
| `food_beverage` | Bar / restaurant / café / lounge | expiry, prep_waste | batches, variants, bulk_to_unit | goods |
| `salon` | Salon & barbershop | service_tickets | batches, expiry, variants, float_shifts, prep_waste | **mixed** |
| `workshop` | Repair & technical | service_tickets | batches, variants, contractor_credit, expiry | **mixed** |
| `momo_agent` | Mobile money & utility agent | float_shifts | service_tickets, batches, variants | **mixed** |
| `hybrid` | Custom | — | all nine | **mixed** |

*Mixed* means the counter takes a service line and a goods line in the same
basket. A salon sells a retouch (work, no stock) and a bottle of shampoo (stock)
on one receipt, and only the shampoo moves the shelf.

### Why "hybrid" is empty on purpose

A hybrid shop's starter catalogue is `[]`. There is no honest guess about what a
shop that repairs phones *and* sells airtime *and* runs a float keeps on the
shelf. Presets exist to remove typing, not to invent an inventory; the onboarding
wizard asks, and an empty catalogue is the correct answer to "we don't know yet".

### The twenty-one trades

Above the module layer sits the **trade preset** the owner picks on Step 1 of
onboarding (or later in *Settings → Business category & features*). Eleven were
there from the start; ten were added for the shops that keep asking, and each
one carries what its day actually needs rather than a duka's defaults:

| Trade (Step 1 name) | Recommended on arrival | The counter it describes |
| --- | --- | --- |
| Supermarket / minimart | scanner, pack sizes, expiry, fast PIN switch, shelf locations, loyalty points | A queue that cannot wait; the second till is a second cashier on the same phone, four thousand lines have a bin code, and the basket that comes back every week earns its discount |
| Restaurant / café & bar | table tabs, kitchen slips, recipe deduction, prep/spoilage log, fast PIN switch | Tabs settle at the end, new items are fired to the grill without re-printing what is cooking, a plate takes its raw materials off the shelf, and the kitchen writes off what it did not sell |
| Butchery / bakery & fresh produce | weight selling, pack sizes, expiry, prep/spoilage, recipe deduction | Cut to order by the kilo, dated the morning it was weighed, and a batch of sausages takes its beef off the shelf |
| Electronics / phones & accessories | IMEI/serial, expiry, scanner, warranty registration, trade-in valuation | Every box has a serial, a warranty record is issued at checkout and looked up by that serial later, and the old phone a customer hands over becomes stock at its appraised cost |
| Auto parts / spare parts & tyres | vehicle compatibility, customer credit, scanner, core exchange ledger | "Does it fit a 2011 Premio?" — the mechanic buys on account, and the old alternator's deposit is held until he brings it back |
| Stationery / bookshop & printing | service tickets, scanner, pack sizes | A book is stock, a photocopy is a service sold per page |
| Cosmetics / beauty supply & perfumery | pack sizes, expiry, scanner, tester tracking | Shade, scent and size are packs of one product; skincare has a date, and the counter tester is not theft |
| Liquor store / depot & wines & spirits | crate deposits, cold & bar pricing, pack sizes, fast PIN switch | Single bottle or crate, cold from the chiller or warm to carry, and the empties come back |
| Laundry / dry cleaning & tailoring | service tickets, customer credit | A ticket per bag, a deposit at drop-off, a balance at pickup |
| Car wash / garage & fuel / lubricants | service tickets, vehicle compatibility, commission, service bays | A bay is a ticket, the attendant is paid on the work, and the board says which vehicle is in which bay |

### Serving conditions — warm, cold, at the bar

A depot sells the same bottle three ways: warm to carry, cold out of the
chiller, and opened at a table. The obvious answer is three products or three
pack rows — and it breaks the shelf, because three rows are three stock counts
and a "sold out" that is only true for one of them.

So a condition is a **price**, not a package (`lib/pos/serving.ts`):

| Rule | How it is kept |
| --- | --- |
| One stock pool | A serving line always sells **one base piece** (multiplier 1). `completeSale` never resolves it to the default pack, so one cold soda moves one soda — not a crate of 24 |
| Three prices, one product | `products.serving_prices = [{ condition, price_ugx, surcharge_ugx, is_active }]`, `condition` ∈ `WARM_TAKEAWAY`, `CHILLED_COUNTER`, `DINE_IN_BAR` |
| Two lines, one shelf | The cart key carries the condition, so warm and cold are two lines at two prices that draw down the same count |
| Margin is visible | The product form shows cost per base piece beside each condition and refuses to save an active condition priced below it |
| Off is off | An inactive condition stays in the row, is hidden at the till, and is never charged — a stale chip falls back to the shelf price, never to zero |

The switch is `serving_price_tiers` (recommended for `liquor`, optional for
`restaurant`). Empties stay a separate promise: the **crate deposit** is charged
per piece and only on a *warm takeaway* line, so a bottle drunk at the bar
carries no crate deposit.

### Testers — the piece that leaves without a sale

A cosmetics counter opens one foundation for customers to try; a salon opens a
bottle of oil it uses on every client; a pharmacy pulls a serum that reached its
date. Each is a sealed piece leaving sellable stock **without a sale**, and a
shop with no word for it writes "missing" at the next count — and blames the
cashier for stock they did not take.

So a tester is a record, not an adjustment (`lib/db/testers.ts`):

| Rule | How it is kept |
| --- | --- |
| One piece, never a pack | One base unit leaves the shelf (one tube, one bottle). A carton of twelve is not a tester |
| The money is explained | The same transaction posts the piece's cost — the shelf's own cost per base piece — as an expense under **Marketing / Tester Expense**, and moves stock by −1 with a movement that points at the tester |
| Nothing left the till | That expense carries the `internal` rail: no cash moved, so no payment row is faked and the drawer still reconciles |
| A manager signed it | An Owner/Manager PIN approval is required, and the approval is re-checked against the roster, so a cashier cannot approve their own tester |
| One open tester per product & shade | A second one needs an override sentence (5+ characters) stored on the row; the shade is part of the test |
| PAO is a calendar promise | "12M" on the label means the same day twelve months later, not 365 days. The board warns 30 days out and turns red once it has passed |
| It ends, it is not deleted | `EMPTY` / `DAMAGED` with who said so and when. The cost stays on the row |

The switch is `tester_tracking` (recommended for `cosmetics`, optional for
`salon`). Where it is off, no "Open as tester" button is drawn, the Operations
board is not offered, and every existing row stays exactly as it was.

**Every capability a trade description names has a switch.** The list that used
to sit here — kitchen and bar order slips, recipe-level ingredient deduction,
service bays, pump litres — has been built, engine and all. What a trade
description promises is now something the owner can turn on and the till can
keep: the scanner, pack sizes, weight units, expiry/batch, credit tabs, tickets,
crate deposits, cold & bar pricing, counter testers, commission, the float, warranty
records, trade-in valuation, the core exchange ledger, per-page/per-minute
metered services, kitchen slips, recipe deduction, service bays and pump meters.
Nothing is named that has no schema behind it.

### Core exchange — the money held for an old part

An alternator is sold with a **core charge**: the mechanic pays a deposit on the
old one he is about to replace, and the shop gives it back when the part comes
through the door. That money is a **liability**, not a price and not revenue —
and it is chased by a person on a clock, which is why it is a record with a due
date rather than a discount.

So a core is a rule on the product plus a row per bill (`lib/core-exchange/ledger.ts`):

| Rule | How it is kept |
| --- | --- |
| The rule is the product's promise | `core_deposit_rules`: a value per unit, a window in days (1–365) and the condition notes ("complete, not cracked, no cut wires"). One live rule per product |
| The bill carries it apart | A core-carrying line adds a separate **Refundable Core Deposit** line, and `sales.core_total` holds the sum. `subtotal` stays the goods, so no sales report ever counts a held deposit as trading |
| One promise per bill line | `core_ledger_entries`: who owes which part, how many, by when, and the deposit held (`unit_value_ugx × qty_owed`). Three alternators are one row, because the mechanic returns them together |
| A return pays its share, to the shilling | `refundFor` splits the deposit across the units owed and the last core takes the remainder. The refund is a `payments` row with `direction: "out"`, so the cash-up sees cash leave the drawer and MoMo is matched like any other rail |
| The part becomes stock | The returned unit enters a **Scrap / Rebuild** product for that part at zero cost (the deposit is not its price), one bucket per part, with a `return_in` movement |
| Keeping it is a signed act | Past `due_date` the board offers **Keep deposit**, which needs an Owner/Manager PIN, writes `FORFEITED` and recognises `forfeited_ugx` as income. The Ledgers expense view reads those rows as income, not as a new payment |
| A void holds nothing | Voiding the bill settles its open cores as `REFUNDED` with no payout — the bill's own refund already returned the money |
| Nothing is deleted | Returned, refunded and forfeited rows stay readable, so "what did we keep in cores last quarter" is a sum, not a memory |

The switch is `core_exchange_ledger` (recommended for `auto_parts`, optional for
`carwash_garage` and the custom shop). Off, the product form hides the rule
panel, the till stops charging a core, and the Operations tab disappears — every
deposit already held keeps its window and can still be returned from the row.

### Shelf locations — where the thing actually is

A supermarket cannot answer "do we have the 100 ml Colgate?" by walking the
aisles during a queue, and a hardware shop cannot tell a new attendant which rack
the 4-inch nails are on. Neither problem is a stock count: the units are already
in the shop. What is missing is a **place** with a code the shelf edge, the phone
and the printed label spell the same way.

So a location is a row (`lib/db/shelves.ts`), and it is a place, never a quantity:

| Rule | How it is kept |
| --- | --- |
| One shelf, one spelling | The code is normalised (`normaliseBinCode`): `"a3 m2"`, `"A3-M2"` and `"a3/m2"` are one bin. A second live bin with the same code is refused |
| A bin is a place | `shelf_locations` carries zone, aisle, level and `bin_code` (`A3-M2`), plus a label a person reads out. The product points at it with `shelf_location_id` |
| Shelf + store = one count | `products.qty_on_shelf + qty_in_store = stock_levels.quantity`. The split is clamped arithmetic: counting a shelf writes **no** movement, expense or payment, because nothing was bought or sold |
| The refill alert is placement | `qty_on_shelf <= shelf_min_qty` → "move stock from Store to A3-M2". It fires only when *both* numbers exist, because "we never counted" is not "empty" |
| One errand per bin | `restockGroups` says the alert once per bin, so a shopkeeper walks to A3-M2 with one tray |
| Bulk, not forty taps | `assignProducts` places many products in one bin in one transaction, one audit row naming them, one outbox row each |
| A bin is retired, not deleted | Archiving sets `is_active` false and is refused while products still point at it — a badge must never name a place the map has retired |
| The shelf edge cannot disagree | The talker prints name, barcode, price and bin from the same row the till sells, on an 80 mm roll or an A4 sheet |

The switch is `shelf_locations` (recommended for `supermarket`; optional for
`hardware`, `pharmacy` and `auto_parts`). Off, the badge disappears from the
stock list and the till card, the map is not offered, and every bin, assignment
and count stays exactly as it was.

### Loyalty points — the phone number that comes back

A supermarket's best customer is the one who was there last Tuesday. A loyalty
card is another plastic thing to lose, so the customer is a **phone number** and
the balance is a sum of rows:

| Rule | How it is kept |
| --- | --- |
| The balance is never stored | `loyalty_ledger` is append-only and every surface sums it (`balanceOf`, `nextBalance`), so the till, the customer profile and Postgres cannot disagree about what a customer owns |
| Earn is spend, less what the shop excluded | `eligibleSpend` drops excluded categories and wholesale-tier lines before `pointsForSpend` divides by the earn rate, and the excluded part still counts on the bill |
| Redemption is a discount, not a tender | Points fold into the bill's discount, so the remainder settles as cash, MoMo or credit in any split — and the tax follows the money actually paid |
| A void appends, never edits | Earned points are clawed back and spent points returned as `ADJUST` rows against the sale (`buildVoidEntries`), so the customer is made whole without rewriting history |
| Corrections are signed | An `ADJUST` needs a reason of 5+ characters, an Owner/Manager PIN, and the approver's name is stamped on the row |
| Points die on a diary date | `expiry_days` ages each earn lot; `sweepExpiredPoints` writes `EXPIRE` rows oldest-first at lookup time, so an offline phone expires them the same way the server would |
| Postgres agrees | `0019_loyalty_points.sql` grants `select` and `insert` only — there is no update or delete policy — and refuses a row whose sign contradicts its type |

The switch is `loyalty_points` (recommended for `supermarket`; optional for
`boutique` and `cosmetics`). Off, the till draws no phone bar, the checkout
offers no redemption, and *Settings → Loyalty rules* is not shown. Existing rows
are untouched, and a sale made without points is a sale as before.

`scripts/check-features.ts` pins a row of each table per trade, so a preset
cannot drift back to a generic till without a test going red.

### Metered services — a page and a minute

A photocopy is not one price: it is a quantity break, a modifier and a floor.
Twenty pages cost less each than two, colour costs more than black, A3 costs more
than A4, and the shop will not start the machine for fifty shillings. The other
half of the counter sells **time** — a PC, a console, a charging bay — where the
price is a rate and the quantity is minutes nobody can count in advance.

Both are the same shape: a price list, and a job priced against it
(`lib/metered/pricing.ts`, `lib/metered/session.ts`).

| Rule | How it is kept |
| --- | --- |
| The ladder is chosen by the page count | `unitRateFor` picks the highest break reached; the base rate is the rung below the first break. The tier is part of the receipt's sentence, so the customer can see which rate they got |
| The order of operations is fixed | tier → colour % → A3 % → × pages → floor → **round up** to the rounding step. The floor is compared on the goods, not on an already-rounded total, so a 500 minimum is 500 and not 600 |
| Paper is counted on sheets | `sheetsFor` halves a double-sided run (rounded up), and consumables are counted per **sheet**, grouped by product — two jobs in one basket take one trip off the ream |
| The till deducts the paper | `completeSale` merges a job's consumables into the same per-product shelf check as the goods, plans FEFO once, and writes a `sale_out` movement naming the job. A job that needs 250 sheets is refused against 250, not per line |
| A metered line is work, not a box | The price list's product must be `track_stock: false`; a consumable must track stock. The till refuses either half the wrong way round |
| Time is derived, never accumulated | `elapsedSeconds` = now (or `paused_at`/`stopped_at`) − `started_at` − `total_paused_sec`. Closing the browser or losing power cannot lose a minute, because no counter is stored and no tick is trusted |
| Minutes are billed, seconds are shown | `billableMinutes` rounds every started minute up, the floor is the price list's, and the rounding step is frozen onto the session when it starts |
| Stopping freezes the price | `stopTimedSession` writes `total_ugx` once; the till refuses a cart line that disagrees with it, and a void hands the session back as `STOPPED_UNPAID` rather than deleting the minutes |
| A write-off is signed | Only a role that may void can close a session with nothing owed, and the reason is stored on the row — a report never counts a write-off as takings |
| Nothing is deleted | A retired price list is `is_active: false`; past bills quote the price they charged, and a session keeps its own snapshot |

The switch is `metered_services` (recommended for `stationery_printing`, optional
elsewhere). Off, the till draws no calculator and no station board, Operations
offers no sessions tab, and *Settings → Per-page & per-minute pricing* is hidden
— every price list and every past session stays exactly as it was.

---

## 3 · What each new shape needed

### Salons & barbershops — `service_tickets`

Duration, stylist, chair: the work is scheduled, so the ticket carries
`assigned_to` and `due_at`. Consumables (relaxer, dye) leave stock through the
normal sale line, not through the ticket — the ticket records **work and money
promised**, the till records **money taken**.

### Repair workshops — `service_tickets` + stages

The same table, read through different stages: a phone goes `queued →
in_progress → waiting_parts → ready → collected`. `item_description` is what
makes a ticket claimable ("Tecno Spark 8, cracked screen, IMEI …111"). A
workshop that cannot say which phone belongs to whom has lost the phone.

### Mobile-money agents — `float_shifts`

```
expected = opening_float + commissions − withdrawals
variance = counted − expected
```

The cashing-up moment, with the arithmetic in `lib/float.ts` as a pure function
so it can be wrong in exactly one place. A short shift is **recorded**, not
smoothed: `-2,500` goes into the audit trail with the agent's name.

### Hardware, agro-vets, boutiques, eateries

The depth the brief asked for, delivered as modules rather than new categories:
`bulk_to_unit` (a length cut from a length), `grading` (bale → grade A/B/C with
the landed cost spread by weight), `prep_waste` (a tray of chapati that did not
sell). Weight and fraction selling ride on the existing `kg`/`g` units rather than
a module of their own: a butchery selling 0.75 kg of beef is not a different kind
of shop, it is a shop whose unit is a kilogram. What these modules change is that
a shop can now be *given* the panel instead of having to know it is there.

---

## 4 · Adapting the interface without breaking the counter

| Surface | Adapts by | Never does |
| --- | --- | --- |
| Nav | `visibleNav(can, hasModule)` — permission **AND** module | grey out a destination it cannot use |
| Operations screen | tab bar built from the shop's modules | show an empty bench to a kiosk |
| Settings → Business shape | essentials locked, add-ons switchable | drop an add-on down the write path silently |
| POS | service lines skip `track_stock` | touch stock for work |
| Onboarding | starter catalogue per category | seed goods into a service-only shop |
| Stock · Sell · Marketing | `useCapabilities()` — one table, keyed by trade | read the category string in a screen |
| Launch | `/choose` when a login runs 2+ businesses | guess "the most recent" shop |

The three things the brief said must not break, and how they are held:

1. **Offline-first IndexedDB.** Dexie goes to **v9** additively — two new stores,
   no field on an existing store changes meaning, every v8 row survives (pinned
   by `tests/categories.test.ts`).
2. **Ledger integrity.** Tickets and floats write through the same guard as
   everything else (`assertCanWrite("sale")` / `"shift"`), and every write leaves
   an audit row plus an outbox op. A deposit is *recorded*; the money moves at the
   till, on a payment row, where the ledger can see it.
3. **POS checkout speed.** The modules are read once per screen from IndexedDB
   (`useModules()`), not per keystroke, and no module adds a network call. A
   service line is *cheaper* than a goods line — it skips the stock path.

## 4a · Changing trade on a phone that already has books

A shopkeeper who opens a bar today and wants to try a boutique tomorrow cannot
get there by uninstalling the app: the icon goes, IndexedDB stays. The trade is
also not something the category picker can change mid-books — switching the shape
re-derives panels, but the sales, stock and staff of the old trade are still in
the same tables.

The honest route is a deliberate clear, and it lives in Settings:

| Step | What happens | Why it is shaped that way |
| --- | --- | --- |
| Save a copy | `readDeviceBooks()` → JSON file with every table and the meta markers | Outside the dialog, so the copy is already on the phone before the warning is read |
| Type the word | `FRESH` (the constant, not a literal in the JSX) | A tap can be a mis-tap; typing cannot |
| Clear | `startFreshOnThisDevice()` in one transaction | A dead battery half-way cannot leave half a shop |
| Land | hard navigation to `/onboarding` | The shell's in-memory session still names a tenant that no longer exists |

Owner only (`settings.manage`), and hidden when `FRESH_START_ON_LOAD` is on — a
demo build rebuilds the sample shop on every load, so a second door there would
lie. The clear keeps every `meta` key except the session pointer; keeping
`seed_version` is what stops the next boot from quietly re-installing the sample
tenant (`tests/fresh-start.test.ts` pins both).

### 4c · Which surfaces a trade owns

`lib/categories/capabilities.ts` is the only place that answers "does this shop
have a QR menu / a kitchen back door / a live order board?". The flags are
`hasBarcodeScanning`, `hasMultiSizeReceiving`, `hasRestaurantMenu`,
`hasKitchenPurchases`, `hasFoodModifiers`, `hasQrSelfOrdering` and
`hasLiveOrdersQueue`, resolved by trade id and falling back to the coarse shape.
A shop gets barcodes and cartons and nothing from the kitchen; a restaurant/bar
gets all seven; a butchery gets the back door without the menu. Hiding a surface
never deletes a row — the data is still there if the trade changes back, and
`tests/capabilities.test.ts` fails if a screen goes back to reading the category
string itself.

---

## 5 · Adding a twelfth category

1. Add the code to `BUSINESS_CATEGORIES` in `types/domain.ts`.
2. Add the profile to `CATEGORY_PROFILES` — the `Record` type makes a missing one
   a compile error.
3. Add `labelKey` / `blurbKey` to `LABEL_KEYS` / `BLURB_KEYS` (literal keys: the
   i18n guard reads literals, not template strings) and translate both packs.
4. Add a starter catalogue — or `[]`, with a reason.
5. If it needs a new panel, add the module to `MODULE_IDS`, then to the category.
6. `npx tsx scripts/check-categories.ts` — it will tell you which of the above
   you forgot, including the SQL enum value.

---

## 6 · What is still deliberately not here

- No per-category *report*. The bench and the float have screens; a salon's
  revenue-per-chair report is a reporting question, not a category question, and
  it belongs with the other reports.
- No scheduling. `due_at` is a promise, not a calendar: there is no "book Aisha
  for 2pm". That needs a conflict model the shop can trust more than a list.
- No commission split per staff member. `commissions` on a float is what the
  agent earned from the network, not what the shop pays its stylists.
