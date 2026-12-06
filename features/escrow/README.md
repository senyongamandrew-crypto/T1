# features/escrow — Module 6

Protected orders for social commerce (WhatsApp/Instagram sellers).

- Buyer pays Hax; funds are held, not released to the shop
- Courier + delivery note
- Release on a 4-digit PIN given by the buyer at delivery
- Disputes freeze the release until a Manager decides
- Refund path that writes back through `payments`

`escrow-panel.tsx` is the Step 1 shell.
