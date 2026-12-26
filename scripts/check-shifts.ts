/**
 * Shift / cash-up invariants.
 *
 * The cash-up is the app's main theft control, so the numbers behind it are
 * checked rather than eyeballed: the seeded expected cash must equal what the
 * payments say it should be, every flagged shift must have an audit row, and
 * stock deductions must reconcile to sale lines.
 */
import fs from "node:fs";
import nodePath from "node:path";
import { buildSeed } from "@/lib/db/seed/build";
import { computeShift, verdictOf, VARIANCE_THRESHOLD } from "@/lib/shifts";

const now = new Date();
const bundle = buildSeed(now);

let failures = 0;
const ok = (label: string, cond: boolean, detail = "") => {
  console.log(`${cond ? "✅" : "❌"} ${label}${detail ? ` — ${detail}` : ""}`);
  if (!cond) failures += 1;
};

const shifts = bundle.shifts;
const open = shifts.filter((s) => s.status === "open");

ok("exactly one shift is open", open.length === 1, `${open.length} open`);
ok("closed shifts have a closed_at", shifts.filter((s) => s.status !== "open").every((s) => s.closed_at));
ok("open shift has no counted cash", open.every((s) => s.counted_cash === null));

const payload = {
  payments: bundle.payments,
  sales: bundle.sales,
  saleItems: bundle.sale_items,
  movements: bundle.stock_movements,
  expenses: bundle.expenses,
  now,
};

for (const shift of shifts) {
  const math = computeShift({ shift, ...payload });
  const storedExpected = shift.status === "open" ? null : shift.expected_cash;
  const delta = storedExpected === null ? 0 : Math.abs(storedExpected - math.expectedCash);

  ok(
    `${shift.id}: expected cash reconciles to payments`,
    delta <= 1,
    `stored ${storedExpected ?? "n/a"} vs computed ${math.expectedCash}`,
  );
  ok(
    `${shift.id}: stock deductions match sale lines`,
    math.stockGap === 0,
    `sell ${math.unitsSold} / deduct ${math.unitsDeducted}`,
  );

  if (shift.status !== "open") {
    const verdict = verdictOf(shift.counted_cash, math.expectedCash);
    const flagged = Math.abs(verdict.amount) >= VARIANCE_THRESHOLD;
    ok(
      `${shift.id}: variance sign matches counted cash`,
      Math.sign(verdict.amount) === Math.sign(shift.cash_variance) &&
        Math.abs(verdict.amount - shift.cash_variance) <= 1,
      `${verdict.amount} vs stored ${shift.cash_variance}`,
    );
    ok(
      `${shift.id}: status ${shift.status} is consistent with a ${flagged ? "real" : "small"} variance`,
      flagged ? shift.status === "flagged" : shift.status !== "flagged",
    );
  }
}

const flagged = shifts.filter((s) => s.status === "flagged");
const varianceAudits = bundle.audit_logs.filter((a) => a.action === "cash_variance");
ok(
  "every flagged shift has an audit row",
  flagged.every((s) => varianceAudits.some((a) => a.record_id === s.id)),
  `${flagged.length} flagged / ${varianceAudits.length} audits`,
);
ok(
  "audit rows are append-only shaped (no before-delete semantics)",
  varianceAudits.every((a) => a.after !== null && a.reason !== null),
);

const openMath = open[0]
  ? computeShift({ shift: open[0], ...payload })
  : null;
if (openMath) {
  console.log("\nOpen shift (Kikuubo):");
  console.log(`  expected cash   UGX ${openMath.expectedCash.toLocaleString()}`);
  console.log(`  MTN / Airtel    UGX ${openMath.expectedMtn.toLocaleString()} / ${openMath.expectedAirtel.toLocaleString()}`);
  console.log(`  sales           ${openMath.salesCount} · UGX ${openMath.salesTotal.toLocaleString()}`);
  console.log(`  ebanja issued   UGX ${openMath.creditIssued.toLocaleString()}`);
  console.log(`  unaccounted gap UGX ${openMath.gap.toLocaleString()}`);
  console.log(`  units sold      ${openMath.unitsSold}`);
  /*
   * The seeded day starts at 09:00. Run this clock before then and the open
   * shift has honestly rung up nothing yet, so "has trading in it" would fail on
   * a perfectly good build. Assert the invariant that holds either way: with no
   * trades the drawer must still expect exactly its float, and with trades the
   * till must have counted them.
   */
  const firstPaymentToday = bundle.payments
    .filter((row) => row.branch_id === open[0].branch_id)
    .map((row) => new Date(row.paid_at).getTime())
    .filter((time) => time >= new Date(open[0].opened_at).getTime() && time <= now.getTime())
    .sort((a, b) => a - b)[0];
  if (firstPaymentToday !== undefined) {
    ok("open shift has trading in it", openMath.salesCount > 0);
  } else {
    ok(
      "a shift opened before the day's first sale expects exactly its float",
      openMath.expectedCash === open[0].opening_float,
      `expected ${openMath.expectedCash} vs float ${open[0].opening_float}`,
    );
  }
  ok("nothing is unaccounted for today", openMath.gap === 0, `gap ${openMath.gap}`);
}

/* -------------------------------------------------------------------------- */
/* The gate and the stamps                                                     */
/* -------------------------------------------------------------------------- */

const root = new URL("..", import.meta.url).pathname;
const slurp = (file: string) => fs.readFileSync(nodePath.join(root, file), "utf8");

const pos = slurp("features/pos/pos-screen.tsx");
ok("the till renders the gate, not a product grid, without a shift", pos.includes("<ShiftGate />"));
ok("the till banner replaces the old staff bar", pos.includes("<ShiftBanner"), "no ShiftBanner");
ok("there is no unauthenticated switch left on the till", !pos.includes("StaffSwitchBar"));

const gate = slurp("features/pos/shift-gate.tsx");
ok("the gate asks for a passkey", gate.includes("SecretField"));
ok("the float is a string-draft field", gate.includes("NumericInput"));
ok("cash-up computes the verdict from expected and counted", gate.includes("verdictOf(counted, expected)"));
ok("a difference demands a reason", gate.includes("shift.reasonRequired"));

const posDb = slurp("lib/db/pos.ts");
ok("a sale is stamped with its drawer", posDb.includes("shift_id: await openShiftId("));
ok("a sale is stamped with its operator", posDb.includes("operator_id: ctx.staff.id"));

const onboarding = slurp("lib/db/onboarding.ts");
ok("onboarding stores the counter label", onboarding.includes("operator_label:"));
ok("onboarding hashes the owner's passkey", onboarding.includes("await secretFor(ownerId, input.ownerPassword"));

console.log(failures === 0 ? "\n✅ shift cash-up invariants pass" : `\n❌ ${failures} failure(s)`);
process.exit(failures === 0 ? 0 : 1);
