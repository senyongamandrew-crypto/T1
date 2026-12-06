# features/momo-reconcile — Module 4

Turns an SMS inbox into reconciled money.

- On-device parsing of MTN MoMo and Airtel Money messages
  (amount, fee, sender, transaction id, balance)
- Confidence scoring; anything under 0.75 goes to "needs review"
- Matching a message to the sale it paid for, or flagging money with no sale
- Duplicate detection on `transaction_id`

`momo-panel.tsx` shows the parsed queue and match UI in read-only form.
