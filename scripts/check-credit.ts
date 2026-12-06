import { buildSeed } from "../lib/db/seed/build";
import { creditState } from "../lib/analytics";
import { ugx } from "../lib/format";
const b = buildSeed(new Date());
const states = creditState(b.customers_credit_ledger);
let total = 0, overdue = 0, n = 0;
for (const c of b.customers) {
  const st = states.get(c.id);
  if (!st) continue;
  total += st.balance;
  overdue += st.overdue;
  if (st.overdue > 0) n++;
  const days = st.oldestDue ? Math.floor((Date.now() - new Date(st.oldestDue).getTime()) / 86400000) : 0;
  console.log(c.name.padEnd(18), "owes", ugx(st.balance).padEnd(13), "overdue", ugx(st.overdue).padEnd(13),
    st.overdue > 0 ? `${days}d late` : "current", `(limit ${ugx(c.credit_limit)})`);
}
console.log("\nTOTAL owed", ugx(total), "| overdue", ugx(overdue), `| ${n} customers late`);
const exp = b.expenses.filter(e => e.category !== "stock_purchase").reduce((s,e)=>s+e.amount,0);
const gp = b.sales.filter(s=>s.status==="completed").reduce((s,x)=>s+x.total-x.cost_total,0);
const rev = b.sales.filter(s=>s.status==="completed").reduce((s,x)=>s+x.total,0);
console.log("30d revenue", ugx(rev), "gross", ugx(gp), `(${((gp/rev)*100).toFixed(1)}%)`, "opex", ugx(exp), "net", ugx(gp-exp));
