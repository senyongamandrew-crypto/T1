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

## Bulk intake

The owner receives what actually arrived: *5 Cartons (100 pcs each)* becomes 500
pieces on the shelf, in one batch, at `72 500 ÷ 500 = 145` a piece. The line cost
is the money on the invoice, so the batches always add up to what left the
drawer; if the invoice total differs from the lines, one press spreads the
difference (largest-remainder allocation — no shillings invented, none lost).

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
