# features/pos — Module 1 (the till)

The Sell tab. Ringing up a sale must work with the network off and finish in
under two seconds; everything here exists to protect that.

| File | Responsibility |
| --- | --- |
| `pos-screen.tsx` | layout, cart state, barcode/scan entry, wiring |
| `product-grid.tsx` | search, category chips, tap-to-add product tiles |
| `cart-panel.tsx` | line editing, VAT breakdown, charge button |
| `voice-entry.tsx` | Web Speech API + typed fallback → parsed lines |
| `checkout-dialog.tsx` | split tender across cash / MTN / Airtel / kwewola (credit), or escrow |
| `receipt-dialog.tsx` | thermal slip, WhatsApp share, print, EFRIS placeholder |
| `escrow.tsx` | pay link + PIN share sheet, held-orders queue, PIN release |
| `pay-order.tsx` | the buyer's page behind the pay link: order, amount, PIN release |
| `use-pos-data.ts` | live products with per-branch stock and package ladders |

## The write path

`lib/db/pos.ts → completeSale()` is one Dexie transaction over ten tables:
sale, lines, payments, stock movements, stock levels, ebanja ledger, escrow,
EFRIS queue, audit log and outbox. Measured at **15 ms** on the seeded shop.

Numbers that must never drift:

- `total = Σ line_total`, `VAT = line_total × rate / (100 + rate)` (prices are
  VAT-inclusive, as they are on a Ugandan shelf).
- `change = cash-like tendered − (total − credit)`.
- Receipt numbers are allocated **inside** the transaction from a per-branch
  counter seeded from the highest existing receipt, so two tabs cannot collide.
- Stock moves once: `sale_out` with a running `quantity_after`; a sale that
  would go below zero is refused before anything is written.

## Selling by the package

The till sells **packages**, and a package is a row in `product_units` — one
integer multiplier on the product's base unit. `lib/pos/cart.ts` holds the rules:

```
1 × Sack 50kg  @ 165 000   ─┐
3 × Half Kg    @   3 800   ─┴─ 51 500 g off ONE shelf
```

- Two pack sizes of one product are **two cart lines** (they have two prices);
  they still draw on **one** stock count, guarded in base units, so a sack and
  three half-kilos cannot together promise more flour than the bag holds.
- The tile's tap sells the default pack; a chip row under it sells any other
  size in one tap. Stock badges count packs of the default size.
- A barcode belongs to a *pack*, not just to a product: the sack and the
  half-kilo carry different codes, and scanning either puts the right one in the
  cart (`findByCode` checks `product_units.barcode` first).
- `stepLine` refuses a `+` that would cross the shelf and quietly drops a line at
  zero; nothing here can create negative stock.

`tests/pos-cart.test.ts` pins the arithmetic, including the 51 500 g mixed-pack
cart and the refusal that follows.

## Voice entry

`lib/pos/parse-voice.ts` is a deterministic parser, not a model:

```
"2 sacks of sugar at 165000"  → Kabuye Sugar 1kg × 2 @ 165,000
"3 cokes and 1 kg rice"       → Coca-Cola crate × 3, Konson Rice 5kg × 1
"sabuni 5, 2 panadol"         → Lux Soap × 5, Panadol × 2
"cement bei 35000"            → Hima Cement 50kg × 1 @ 35,000
```

It understands English and Luganda numbers (`emu`, `bbiri`, `ssatu`), synonyms
(`sukali`, `mafuta`, `sabuni`, `coke`, `mabati`), sizes (`2kg`, `500ml`) and
price markers (`at`, `for`, `bei`, `@`).

It also understands **packages**: "two sacks of sugar at 165000" becomes the
sack rung of that sugar at the spoken price, "three half kilos" the half-kilo
rung, "2 cartons of omo" the 100-piece box. `resolveUnit()` matches the words
the customer used against the unit's own name and its printed size, and returns
`null` when it is not sure — the line then keeps the till's default pack rather
than guessing between two similar sizes. A barcode read aloud is a number, not a
pack size, and stays out of the match.

An unmatched phrase comes back with `product: null` and the sheet asks the
cashier to pick — never a guess. `tests/pos-cart.test.ts` and
`scripts/check-pos.ts` pin this behaviour.

## Escrow

1. Cashier toggles **Send a pay link** on the checkout sheet.
2. `completeSale` stores the order as `held`, with `sha256(order_ref + ":" + pin)`
   and only the last two PIN digits visible.
3. The share sheet gives the buyer the link and the 6-digit PIN over WhatsApp.
   The link is `/pay?b=<business_id>&o=<order_ref>`, resolved by `pay-route.tsx`
   which shows the shop, the amount held, the items and a PIN box — so the buyer
   (or the rider at the door) can confirm delivery without the merchant's
   navigation. It is scoped by business id, so one shop's link cannot open
   another shop's order.
4. The rider types the PIN in **Escrow awaiting delivery** → funds move to the
   merchant ledger (`payments`, method `escrow`), the order is `released`, and
   the audit trail records who did it.
5. A wrong PIN increments `pin_attempts` and logs `permission_denied`; five
   attempts locks the order for a manager.

Server side this is `fn_confirm_escrow()` in `supabase/migrations/0004_pos_escrow.sql`
— the client cannot release money on its own.

The pay page reads the escrow from the shop's own device, because this app is
offline-first: an order lives on the phone that created it. When the link is
opened somewhere that order has never synced to, the page says so plainly
("this order is not on this device") instead of pretending a server can see it.

## Receipts

`lib/pos/receipt.ts` builds one 34-column string used by the on-screen slip, the
WhatsApp message and the thermal print (`@media print` in `globals.css` targets
`.receipt-print`, 80mm roll). Lines name the package sold — `Posho · Sack 50kg` —
because a dispute over a delivery turns on exactly that.

The slip is translated, not hardcoded: it reads the same dictionary as the rest
of the app (`receipt.customer`, `receipt.vatIncluded`, `receipt.escrowHeld`…).
The EFRIS block prints the real fiscal document number when the sale's
`efris_tax_records` row has been accepted, and otherwise prints the placeholder
line with "— — —" and "EFRIS queued offline". A fiscal number is never invented
on the device.
