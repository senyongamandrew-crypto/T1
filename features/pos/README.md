# features/pos — Module 1 (the till)

The Sell tab. Ringing up a sale must work with the network off and finish in
under two seconds; everything here exists to protect that.

| File | Responsibility |
| --- | --- |
| `pos-screen.tsx` | layout, cart state, barcode/scan entry, wiring |
| `product-grid.tsx` | search, category chips, tap-to-add product tiles |
| `cart-panel.tsx` | line editing, VAT breakdown, charge button |
| `voice-entry.tsx` | Web Speech API + typed fallback → parsed lines |
| `checkout-dialog.tsx` | split tender across cash / MTN / Airtel / kukopa, or escrow |
| `receipt-dialog.tsx` | thermal slip, WhatsApp share, print, EFRIS placeholder |
| `escrow.tsx` | pay link + PIN share sheet, held-orders queue, PIN release |
| `use-pos-data.ts` | live products with per-branch stock, categories, open escrows |

## The write path

`lib/db/pos.ts → completeSale()` is one Dexie transaction over ten tables:
sale, lines, payments, stock movements, stock levels, kukopa ledger, escrow,
EFRIS queue, audit log and outbox. Measured at **15 ms** on the seeded shop.

Numbers that must never drift:

- `total = Σ line_total`, `VAT = line_total × rate / (100 + rate)` (prices are
  VAT-inclusive, as they are on a Ugandan shelf).
- `change = cash-like tendered − (total − credit)`.
- Receipt numbers are allocated **inside** the transaction from a per-branch
  counter seeded from the highest existing receipt, so two tabs cannot collide.
- Stock moves once: `sale_out` with a running `quantity_after`; a sale that
  would go below zero is refused before anything is written.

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
price markers (`at`, `for`, `bei`, `@`). An unmatched phrase comes back with
`product: null` and the sheet asks the cashier to pick — never a guess.
`scripts/check-voice.ts` pins this behaviour.

## Escrow

1. Cashier toggles **Send a pay link** on the checkout sheet.
2. `completeSale` stores the order as `held`, with `sha256(order_ref + ":" + pin)`
   and only the last two PIN digits visible.
3. The share sheet gives the buyer the link and the 6-digit PIN over WhatsApp.
4. The rider types the PIN in **Escrow awaiting delivery** → funds move to the
   merchant ledger (`payments`, method `escrow`), the order is `released`, and
   the audit trail records who did it.
5. A wrong PIN increments `pin_attempts` and logs `permission_denied`; five
   attempts locks the order for a manager.

Server side this is `fn_confirm_escrow()` in `supabase/migrations/0004_pos_escrow.sql`
— the client cannot release money on its own.

## Receipts

`lib/pos/receipt.ts` builds one 34-column string used by the on-screen slip, the
WhatsApp message and the thermal print (`@media print` in `globals.css` targets
`.receipt-print`, 80mm roll). The EFRIS block prints "queued offline" until the
fiscal document number arrives — which is exactly what happens in a shop with
no network.
