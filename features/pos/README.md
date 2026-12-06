# features/pos — Module 1 (till)

Owns everything that happens between a customer reaching the counter and money
landing in the drawer.

- Product search / barcode scan (offline index in Dexie)
- Cart, quantities, discounts (role-gated)
- Payment sheet: cash, MTN MoMo, Airtel Money, kukopa, escrow, **split payments**
- Held (parked) sales
- Receipt render + WhatsApp share
- Writes: `sales`, `sale_items`, `payments`, `stock_movements` (sale_out),
  `customers_credit_ledger` (when credit), `efris_tax_records`

`sell-preview.tsx` in this folder is the Step 1 shell only — the checkout button
is intentionally disabled. Module 1 replaces it with a working `SellScreen`.
