# features/ledgers — Module 3

Three books, one screen, because the same person closes all three at 8pm.

| File | Responsibility |
| --- | --- |
| `ledgers-screen.tsx` | tabs: Ebanja · MoMo · Expenses |
| `kukopa-tab.tsx` (renders the Ebanja tab) | debtor list, reliability badges, days late, reminder + repayment |
| `reminder-dialog.tsx` | EN/LG message with the exact balance and the MoMo number |
| `repayment-dialog.tsx` | partial or full repayment into cash / MTN / Airtel |
| `momo-tab.tsx` | paste an SMS, read it, decide what the money is |
| `expenses-tab.tsx` | six quick categories, paid from a chosen rail |
| `use-ledgers-data.ts` | debtors, MoMo messages, expenses, matcher inputs |

## Ebanja (customer credit)

`lib/ledgers/debtors.ts` derives every debtor from the credit ledger — balance,
oldest due date, days late — and scores a badge from the worse of the owner's
trust score and how long the money has actually sat there. The reminder is
generated in English and Luganda from the same figures, so the two versions can
never disagree, and the SMS parts counter shows what it costs to send.

## MoMo reconciler

`lib/ledgers/parse-momo.ts` reads the telco's confirmation text: amount (never
the fee, never the balance), fee, balance, transaction id, sender name/phone in
either order, and timestamps in day-first, ISO or month-name form. Confidence is
earned field by field; anything under 0.75 lands in *needs review*.

`lib/ledgers/match-momo.ts` then scores the three possible homes for the money —
an unpaid sale, an ebanja debt, or the owner's own pocket — and shows the
reasons. **Personal is a first-class answer**: money that isn't the shop's must
never be booked as income, or the till is short at cash-up.

## Expenses

Six categories the brief names, mapped to the schema's `expense_category`, each
writing an expense row *and* a payment row from the rail that actually paid —
so the shift cash-up still balances.

## Server

`supabase/migrations/0006_ledgers.sql` adds `fn_reconcile_momo()` and
`fn_apply_kukopa_payment()` (the authoritative versions of the client logic; the
SQL names keep the historical `kukopa` spelling for compatibility),
`match_kind` on the message, a unique index on `payments.provider_tx_id`, and
the `v_kukopa_debtors` view, `v_momo_unmatched` and `v_expense_month` views.
