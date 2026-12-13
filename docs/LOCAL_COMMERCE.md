# Local commerce: the rails, the queue, and the paperwork

Hax is used where the money is cash, a wallet, a bank slip or a promise, where
the network drops mid-sale, and where the delivery arrives in parts with a boda
bill nobody wrote down. This document is the contract for those four realities.

---

## 1 · Money that does not lie

Two different formatting jobs, and confusing them costs money in both directions.

| What | Function | Example | Why |
| --- | --- | --- | --- |
| Money a customer hands over | `ugx()` / `ugxPlain()` | `UGX 45,000` | UGX has no minor unit in practice. A receipt that says `45,000.00` looks broken, and a till that shows decimals gets typed into with decimals. |
| A unit cost | `ugxExact()` / `ugxPerUnit()` | `UGX 4.5/g`, `UGX 0.83` | Sugar bought at 4,500/kg costs 4.5 shillings per gram. Rounding that to "5" is a 10% error on a 100 kg sack — a shop that loses money on every sale without noticing. |
| A quantity | `formatQty()` | `0.75`, `1,200` | 0.75 kg of beef is a different order from 1 kg; 1,200 pcs is unreadable without grouping. |
| Typed money | `parseUgx()` | `45k` → 45000, `1.5m` → 1500000 | On a phone in a busy shop, "45k" is three taps where "45000" is five. |

The rule of thumb: **totals, balances, receipts and ledger entries use `ugx`.**
Anything that is a *rate* — cost per gram, per ml, per piece, margin per base
unit — uses `ugxExact`/`ugxPerUnit`. The shelf's cost column, which is the one
place both appear, shows the pack cost in whole shillings and the per-base cost
in exact decimals (as a tooltip).

---

## 2 · The rails, and the proof that money moved

`lib/domain.ts → PAYMENT_METHODS` is the whole list. Adding a rail means adding it
to the union, the three label maps, a tone, a CSS token, the SQL enum and the
picker — `scripts/check-local.ts` fails if any of those is missed.

| Rail | Reference expected | Settled when |
| --- | --- | --- |
| `cash` | no — the note is in the drawer | counted at the counter |
| `mtn_momo` | yes — the SMS transaction id | matched against the MoMo message |
| `airtel_money` | yes | matched against the message |
| `bank_transfer` (Absa, Stanbic, Centenary…) | yes — the slip number | matched against the statement |
| `credit` (customer tab / kawala) | no | when the customer pays |

- **Split payments** are the normal case, not an exception: the checkout dialog
  takes an amount per rail, and the sale records one `payment` row per rail.
  Half cash + half bank slip is two rows, both pointing at the same sale.
- **References** are optional (a busy counter must never be blocked over a number
  the customer will read out later) but when given they are normalised
  (`ABSA-887412`), stored in `reference` and `provider_tx_id`, printed on the
  receipt, and **checked for re-use** — a MoMo id that already paid for another
  sale is refused, because that is a double-entry, not a second customer.
- **A part payment against a sale** is a `credit` tender for the balance: the
  customer pays 20,000 now and the tab carries the rest. The debt is written by
  the existing credit ledger, with its own audit trail.

Nothing here moves money. The till records what happened; the ledger and the
MoMo reconciler decide whether the shop agrees.

---

## 3 · Offline, in order, with a clock

The queue is a write-ahead log: every mutation writes its row, an audit entry and
an outbox op in one IndexedDB transaction. Three rules make replay safe.

1. **Nothing is lost.** A failed push never deletes the op. The row stays in
   IndexedDB with `sync_status: "pending"` until it lands.
2. **Order per entity.** If the op that created a sale has not landed, the ops
   for that entity that follow it are *held* for this pass. Pushing a payment for
   a sale the server has never seen creates a dangling record — the bug that
   makes a shop's takings reappear twice after a bad day.
3. **Backoff per op.** A transient failure (a dropped bar of signal) keeps the op
   `pending` with `next_attempt_at = now + 15s · 2^(n-1)`, capped at 10 minutes,
   ±15% jitter so a hundred phones coming back online do not push in the same
   second. After `MAX_AUTO_ATTEMPTS` (6) the op is parked as `failed` — visible,
   retryable by hand (`retryOp`, `retryAllFailed`), never deleted.

`DrainSummary` reports `synced`, `conflicts`, `failed`, `blocked` (held behind an
entity's earlier failure) and `waiting` (inside a backoff window), so the sync
drawer can tell the owner which of those it is looking at.

**What still works with no signal:** the till, stock receiving (including
transport and supplier invoices), customer lookup, shifts, tickets, floats and
every ledger write. The only things that pause are the money rails that need a
third party to confirm (MoMo, Airtel, escrow) — and they pause with a message,
while cash and the customer tab keep taking the sale.

---

## 4 · Deliveries, transport and the supplier tab

### Receiving is landed, not just counted

A delivery costs more than the invoice: the boda from Nakawa, the lorry from
Mbale, the loader's tip. `lib/inventory/landed.ts` splits that transport across
the lines it carried — by **value**, by **quantity**, or **manual** figures — and
guarantees the shares sum to the transport *to the shilling* (the odd shilling
goes to the largest line). The share is folded into each line before the batch is
costed, so the shelf carries the real cost and every later margin is honest.

### A debt, not an expense

`supplier_invoices` (Dexie v10, `0013_local_commerce.sql`) records one delivery
per supplier: invoice number, delivery-note number, goods value, transport, total,
what has been paid, and a due date derived from the supplier's terms.

- **Paid at the gate** → status `paid`, and the stock write already booked an
  expense and a payment row.
- **On account** → status `open`, **no expense** (no money left the till), and a
  due date the owner can see.
- **A part payment** → `part_paid`; the balance moves by the payment amount, and
  the payment is written twice on purpose: an `expense` (the cash-flow book) and a
  `payment` (the rail, the reference, the reconciliation queue).
- Over-paying is refused, not clamped. Paying a settled invoice is refused.

Everything surfaces in **Ledgers → Suppliers**: amount owed per invoice, days
until due, transport included, and a pay form with the four rails.

### Deliveries in parts

A supplier who promises 20 sacks and delivers 12 has delivered 12. Each purchase
order line keeps `quantity_received`; the order's status follows the arithmetic:

```
everything delivered → received
some delivered       → partially_received
nothing delivered    → unchanged
```

`receiveAgainstOrder()` records the delivery (stock, transport, invoice) and then
closes or keeps the order open. Over-delivery is accepted and recorded as it
happened — a surplus is a fact, not an error.

### Who has the goods

A sale records `fulfilment: "pickup" | "delivery"` and, for a delivery, the rider.
The receipt prints it. There is deliberately **no delivery fee** field yet: that
is pricing work (a fee is income and needs its own line and VAT treatment), and
pretending it is a note would produce a receipt that does not add up.

---

## 5 · Customer credit (madeni / ebanja)

Already in the product and unchanged by this work: per-customer balances, partial
repayments, reminder SMS with a firm/late tone, overdue ageing, and an append-only
`customers_credit_ledger` where every entry carries `balance_after`, the actor and
the time. The supplier tab is the mirror of it: there the shop is the debtor.

---

## 6 · The gate

`npx tsx scripts/check-local.ts` (part of `npm run check:all`) asserts:

- every rail has a label, short code, rail name and tone in both complete packs;
- `bank_transfer` exists in the SQL enum and in the till;
- references are only expected on the three rails where a third party holds the
  money, that they are normalised, refused when replayed, and printed;
- `ugx()` rounds and `ugxExact()` does not, and the shelf uses the exact one;
- the queue holds order, backs off, and parks only after six attempts;
- transport shares always sum exactly, and landed cost includes them;
- receiving on account writes no expense, paying writes one, and overpaying is
  refused;
- `partially_received` exists in the engine and in the order list;
- Dexie v10 declares `supplier_invoices` and the v9 snapshot did not grow it.

`tests/local-commerce.test.ts` proves the same things against a real (fake)
IndexedDB, including a part-paid invoice settling over two payments and an order
closing after a second delivery.
