# features/inventory — Module 2 (Stock control)

Products, the batches they arrive in, and the audit trail that proves every
number changed for a reason.

| File | Responsibility |
| --- | --- |
| `stock-screen.tsx` | master list, filters, KPIs, batch health, purchase-order book |
| `use-inventory-data.ts` | live rows: quantity, weighted cost, margin, expiry, 30-day velocity |
| `product-sheet.tsx` | Product & Packaging Builder: preset ladder, tier prices, live margins |
| `intake-sheet.tsx` | bulk intake: cartons and sacks in, supplier, invoice total, expiry |
| `batch-health.tsx` | 30 / 60 / 90-day expiring batches and the capital sitting in them |
| `wastage-sheet.tsx` | write-off (damage / expiry / missing) |
| `purchase-order-sheet.tsx` | pick low stock → compose the message → WhatsApp, SMS or the demo gateway |
| `ussd-dialog.tsx` | the feature-phone gateway, drawn on screen and labelled as a demo |

## The master list

Four filters — All, Low stock, Out of stock, Expiring soon — over one row per
product for the selected branch. Each row carries buying price (the **weighted
average**, not the last invoice), selling price, margin on the shelf price, the
count on hand, and the batch that expires first.

Costs and margins are hidden for Cashier accounts (`product.view_cost`), both in
the UI and by RLS on the server.

## Product & packaging

One product, one base unit (piece, gram, millilitre), many sellable packages.
The builder opens on a **unit structure preset** — *Piece → Packet → Carton*,
*Grams → Quarter → Half → Kg → Sack*, *Single Bottle → Crate* — and stores each
rung as an integer multiplier:

```
Single Piece   ×1      UGX 200     margin 32%
10-Pack        ×10     UGX 1 800   margin 24%
Box (100 pcs)  ×100    UGX 16 000  margin 21%
```

Type what the bulk package cost and every margin fills in from that batch cost —
`margin = (price − cost × multiplier) / price` — never from the last selling
price. Wholesale needs a price **and** a threshold, must sit below the retail
price, and one rung (and only one) is the till's default. A rung removed from
the ladder is deactivated, never deleted, because old receipts still point at it.

## Bulk intake — and mixed sizes on one delivery

The owner receives what actually arrived: *5 Cartons (100 pcs each)* becomes 500
pieces on the shelf, in one batch, at `72 500 ÷ 500 = 145` a piece. The line cost
is the money on the invoice, so the batches always add up to what left the
drawer; if the invoice total differs from the lines, one press spreads the
difference (largest-remainder allocation — no shillings invented, none lost).

A lorry does not arrive in one size. "5 cartons **and** 6 loose bottles" is the
normal delivery, so each product is a **card** carrying as many size rows as the
delivery needs:

```
Rockboom        5 × Carton (24)  @ 18 000      + 120 bottles   90 000
                6 × Bottle (1)    @    750     +   6 bottles    4 500
                ─────────────────────────────────────────────────────
                +126 bottles                                   94 500

Blue Band       3 × Box (12)     @ 24 500      +  36 tins      73 500
                2 × Tin (1)       @ 2 041.6667 +   2 tins       4 083.3333
                ─────────────────────────────────────────────────────
                +38 tins                       77 583.3333 → UGX 77 583
```

Three rules make that arithmetic safe, and all three live in
`lib/inventory/mixed-intake.ts` (pinned by `tests/mixed-intake.test.ts` and
`tests/mixed-receive.test.ts`):

* **Nothing rounds before the screen prints it.** A tin at `24 500 ÷ 12` stays
  2 041.6667 in state, so twelve loose tins are 24 500 — not 24 504 (which is what
  rounding the tin to 2 042 first invents) and not 24 492. The footer and each row
  round once, at render.
* **Pack cost and line total are two ways into the same fact.** A clerk can type
  what one carton cost or what the whole row cost; the other follows exactly, and
  `anchor` remembers which was typed last so a quantity change moves the other one
  instead of fighting them. Size changes (a carton that now holds 12) re-price one
  pack at the row's own cost per base unit.
* **The saved price comes from the delivery, not a second table.** After a
  delivery, each size's pack price is remembered in `meta` (`pack-costs.ts`), and
  the batch keeps the exact cost per base unit; the next sheet fills the box from
  the remembered pack price, then the newest batch, then the shelf average, then
  the product's own buying price. No price is ever guessed and rounded.

`+ Add another size` on the card picks the smallest size the product sells that
this delivery is not already using — carton → bottle in one tap. One `Save
delivery` writes every size row in a single transaction: the shelf count is the
sum of the rows, the weighted average is `(on hand × average + delivery cost) ÷
(on hand + units received)`, and the batches add up to the invoice.

A supplier is required, and can be added from the sheet with a name and a phone.
Expiry is mandatory wherever the category tracks it; `receiveStock` refuses the
delivery rather than letting an undated milk crate onto the shelf.

## Expiry & batch health

Batches with stock left, soonest expiry first, valued at **what was paid** — not
at the hope of a sale. The 30 / 60 / 90-day windows are nested and exclude stock
that has already expired, which gets its own tab and its own total. The action is
"change prices", which opens the same packaging builder: discounting is an edit,
not a new concept.

## Stock in

A delivery is not a quantity bump; it is a new batch.

```
newAvg = (onHand × currentAvg + qtyIn × invoiceCost) / (onHand + qtyIn)
```

The shelf price never moves. If the owner paid on delivery, the same transaction
writes an `expenses` row (`stock_purchase`) and an outgoing `payments` row, so
the drawer and the shelf agree. Every delivery prints a GRN
(`GRN-261206-238`) which is stamped on the movement, the batch and the audit row.

## Wastage

Damaged, expired and missing stock all leave through one door, and that door has
a lock: **the reason is mandatory** (five characters minimum) and is copied onto
the movement, the audit row and the running batch. Write-offs are consumed FEFO —
the oldest expiry goes first — so the batch that is left on the shelf is the one
the label on the box describes.

## Supplier orders

1. The sheet groups what is below its reorder point by supplier. Quantities are
   in **whole packages from the product's own ladder** — one `Sack 50kg`, or
   fourteen `2 Kg` packs — never a number of grams: `suggestedOrderPacks()` tops
   the shelf back up to twice its reorder point and rounds up to the pack being
   ordered. Each line is priced per pack (`packCost()`), so the total is the
   money the wholesaler will ask for.
2. It composes the exact text a wholesaler will read — itemised by pack, priced,
   totalled, ending with `Reply OK to confirm. Ref PO-0007`.
3. **WhatsApp** opens a real `wa.me` link with that text. **SMS** opens the
   handset's messaging app with the same text and records the same order — a
   phone with no data can still order. **USSD** opens the demo gateway.
4. Either way the order lands in `purchase_orders` with the channel, timestamp
   and the message as sent, so the shop can prove what it asked for.

### `*284#` is a placeholder, and the UI says so

The shortcode is **not connected to a carrier** in this prototype: no airtime,
nothing leaves the phone, and the handset frame is labelled `DEMO`. What is real
is the adapter contract in `lib/inventory/gateway.ts` — `whatsappUrl()`,
`smsUrl()`, `gatewayRequest()` (`sessionId`, `phoneNumber`, `serviceCode`,
`text`) and the `TRANSPORT_STATUS` table that marks WhatsApp `live`, SMS
`handset` and USSD `placeholder`. Pointing a live aggregator (Africa's Talking,
Yo! Payments) at `gatewayRequest()` replaces the transport; the PO text, the
menu tree and the audit trail stay as they are.

Owner-only (`supplier.order`): a manager can receive stock and write it off, but
committing the shop to a supplier's price is the owner's call.

## Server

`supabase/migrations/0005_inventory.sql` rewrites `fn_apply_stock_movement()` to
maintain the weighted average and the batch table, adds `purchase_orders`, and
exposes `v_expiring_batches`, `v_reorder_list` and `v_batch_drift` (which should
always be empty).
