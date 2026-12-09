# features/dashboard — Home tab

The shopkeeper's first screen. Everything here is about **today's money** and
**what needs a decision**, never about browsing.

Owned surfaces:

| File | Responsibility |
| --- | --- |
| `dashboard-screen.tsx` | layout + greeting + latest sales |
| `cashflow-cards.tsx` | total sales, cash in drawer, MTN, Airtel, credit given (kwewola), gross profit (owner only) |
| `quick-actions.tsx` | new sale, record expense, log ebanja repayment |
| `expense-dialog.tsx` | writes `expenses` + a cash-out `payment` + audit + outbox |
| `kukopa-dialog.tsx` (logs an ebanja repayment) | writes a `repayment` ledger entry with `balance_after` |
| `shift-widget.tsx` | shift cash-up: expected vs counted, variance, history |
| `alerts-feed.tsx` | low stock, ebanja due, escrow awaiting release, MoMo to match |

Data comes from `lib/hooks/use-dashboard-data.ts`; the money maths lives in
`lib/shifts.ts` (pure, unit-tested by `scripts/check-shifts.ts`); every write
goes through `lib/db/mutations.ts`.

## The cash-up

Expected cash is **recomputed from payments**, not read from the shift row:

```
expected_cash = opening_float
              + cash payments in
              − cash payments out
              − petty-cash expenses (transport, utilities, airtime, security, other)
```

Rent, stock purchases and tax are excluded on purpose — they are paid from the
bank, and counting them would let a short drawer hide behind a big bill.

`variance = counted − expected`. Anything at or above **UGX 5,000** flags the
shift, requires a written reason, and is appended to `audit_logs`
(`cash_variance`). Cashiers can close their own shift, but a variance lands as
"awaiting manager review" and cannot be edited afterwards.

The widget also cross-checks **stock against money**: units deducted by
`sale_out` movements versus units on the sale lines. A gap means stock left the
shelf without a sale being recorded.
