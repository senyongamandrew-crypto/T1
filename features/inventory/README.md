# features/inventory — Module 2 (Stock control)

Products, the batches they arrive in, and the audit trail that proves every
number changed for a reason.

| File | Responsibility |
| --- | --- |
| `stock-screen.tsx` | master list, filters, KPIs, purchase-order book |
| `use-inventory-data.ts` | live rows: quantity, weighted cost, margin, expiry, 30-day velocity |
| `stock-movement-dialog.tsx` | stock-in (delivery) and write-off (damage / expiry / missing) |
| `purchase-order-sheet.tsx` | pick low stock → compose the message → WhatsApp or `*284#` |
| `ussd-dialog.tsx` | the feature-phone gateway, drawn on screen |

## The master list

Four filters — All, Low stock, Out of stock, Expiring soon — over one row per
product for the selected branch. Each row carries buying price (the **weighted
average**, not the last invoice), selling price, margin on the shelf price, the
count on hand, and the batch that expires first.

Costs and margins are hidden for Cashier accounts (`product.view_cost`), both in
the UI and by RLS on the server.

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

1. The sheet groups what is below its reorder point by supplier and prefills
   `max(2 × reorder_level − onHand, 1)`.
2. It composes the exact text a wholesaler will read — itemised, priced, totalled,
   ending with `Reply OK to confirm. Ref PO-0007`.
3. **WhatsApp** opens a real `wa.me` link with that text; **`*284#`** drives the
   same order through a simulated USSD menu for a phone with no data.
4. Either way the order lands in `purchase_orders` with the channel, timestamp
   and the message as sent, so the shop can prove what it asked for.

Owner-only (`supplier.order`): a manager can receive stock and write it off, but
committing the shop to a supplier's price is the owner's call.

## Server

`supabase/migrations/0005_inventory.sql` rewrites `fn_apply_stock_movement()` to
maintain the weighted average and the batch table, adds `purchase_orders`, and
exposes `v_expiring_batches`, `v_reorder_list` and `v_batch_drift` (which should
always be empty).
