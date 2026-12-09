import { buildSeed } from "../lib/db/seed/build";
import { ugx } from "../lib/format";
const b = buildSeed(new Date());
const today = new Date().toDateString();
for (const br of b.branches) {
  const sales = b.sales.filter((s) => s.branch_id === br.id && s.status === "completed" && new Date(s.sale_at).toDateString() === today);
  const lows = b.stock_levels.filter((l) => l.branch_id === br.id && l.quantity <= l.reorder_level);
  const outs = lows.filter((l) => l.quantity === 0);
  console.log(br.name.padEnd(18), sales.length, "sales", ugx(sales.reduce((s, x) => s + x.total, 0)),
    "| low", lows.length, "out", outs.length, "| stock value", ugx(b.stock_levels.filter(l=>l.branch_id===br.id).reduce((s,l)=>s+l.quantity*l.avg_cost,0)));
}
const week = b.sales.filter((s) => s.status === "completed" && Date.now() - new Date(s.sale_at).getTime() < 7*86400000);
console.log("7d revenue", ugx(week.reduce((s,x)=>s+x.total,0)), "gross profit", ugx(week.reduce((s,x)=>s+x.total-x.cost_total,0)));
