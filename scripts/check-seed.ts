import { buildSeed } from "../lib/db/seed/build";
import { ugx } from "../lib/format";

const b = buildSeed(new Date());
const fail: string[] = [];
const check = (cond: boolean, msg: string) => { if (!cond) fail.push(msg); };

const counts = Object.fromEntries(Object.entries(b).map(([k, v]) => [k, (v as unknown[]).length]));
console.log(counts);

// unique ids
for (const [key, rows] of Object.entries(b)) {
  // Reference rows (category templates) are keyed by `code`; health logs are
  // keyed by `log_id`, the column name Postgres gives them.
  const ids = (rows as { id?: string; code?: string; log_id?: string }[]).map(
    (r) => r.id ?? r.code ?? r.log_id ?? "",
  );
  check(new Set(ids).size === ids.length, `duplicate ids in ${key}`);
}

// referential integrity
const productIds = new Set(b.products.map((p) => p.id));
const saleIds = new Set(b.sales.map((s) => s.id));
check(b.sale_items.every((i) => saleIds.has(i.sale_id)), "sale_item with bad sale_id");
check(b.sale_items.every((i) => productIds.has(i.product_id)), "sale_item with bad product_id");
check(b.payments.every((p) => !p.sale_id || saleIds.has(p.sale_id)), "payment with bad sale_id");
check(b.stock_movements.every((m) => productIds.has(m.product_id)), "movement with bad product_id");
const custIds = new Set(b.customers.map((c) => c.id));
check(b.customers_credit_ledger.every((e) => custIds.has(e.customer_id)), "ledger with bad customer");

// money sanity
check(b.sales.every((s) => Number.isFinite(s.total) && s.total >= 0), "bad sale total");
check(b.sales.every((s) => s.amount_paid <= s.total), "overpaid sale");
check(b.sales.every((s) => Math.abs(s.total - (s.subtotal - s.discount_total)) < 0.001), "total mismatch");
check(b.sales.every((s) => s.cost_total > 0), "zero cost sale");

// credit integrity: running balance must equal sum of entries per customer
for (const c of b.customers) {
  const entries = b.customers_credit_ledger.filter((e) => e.customer_id === c.id);
  if (!entries.length) continue;
  let running = 0;
  for (const e of entries) {
    running += e.amount;
    check(Math.abs(running - e.balance_after) < 0.001, `balance drift for ${c.name}: ${running} vs ${e.balance_after}`);
  }
  check(running >= 0, `negative balance for ${c.name}: ${running}`);
  console.log(`  ${c.name.padEnd(18)} owes ${ugx(running)}  (${entries.length} entries)`);
}

const completed = b.sales.filter((s) => s.status === "completed");
const today = completed.filter((s) => new Date(s.sale_at).toDateString() === new Date().toDateString());
const todayTotal = today.reduce((s, x) => s + x.total, 0);
console.log("today:", today.length, "sales", ugx(todayTotal));
console.log("30d sales:", completed.length, "value", ugx(completed.reduce((s, x) => s + x.total, 0)));
console.log("pending:", b.sales.filter((s) => s.sync_status === "pending").length,
  "conflict:", b.sales.filter((s) => s.sync_status === "conflict").length);
console.log("credit outstanding:", ugx(b.customers_credit_ledger.reduce((s, e) => Math.max(s, e.balance_after), 0)));
console.log("low stock items:", b.stock_levels.filter((l) => {
  const p = b.products.find((x) => x.id === l.product_id)!;
  return l.quantity <= p.reorder_level;
}).length);

if (fail.length) { console.error("FAILURES:\n" + fail.slice(0, 20).join("\n")); process.exit(1); }
console.log("\n✅ all seed invariants pass");

// overdue breakdown (what the ebanja panel will show)
console.log("\nOverdue:");
for (const c of b.customers) {
  const entries = b.customers_credit_ledger.filter((e) => e.customer_id === c.id);
  if (!entries.length) continue;
  const bal = entries[entries.length - 1].balance_after;
  const dues = entries.filter((e) => e.due_date).map((e) => new Date(e.due_date!).getTime());
  const oldest = dues.length ? Math.min(...dues) : null;
  const overdue = oldest && oldest < Date.now() && bal > 0;
  if (overdue) console.log(`  ${c.name} ${ugx(bal)} — ${Math.floor((Date.now() - oldest) / 86400000)}d past oldest due (limit ${ugx(c.credit_limit)})`);
}
