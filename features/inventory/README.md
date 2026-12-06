# features/inventory — Module 2

Products, stock and the movements that prove them.

- Product CRUD (cost prices are Owner/Manager only)
- Barcodes, units, categories, supplier links
- Stock adjustments with a written reason
- Branch transfers (mirrored `transfer_out` / `transfer_in` movements)
- Purchase receipts ("stock in") and low-stock reorder list
- Pharmacy/hardware expiry batches

`stock-preview.tsx` is the Step 1 read-only shell with working filters.
