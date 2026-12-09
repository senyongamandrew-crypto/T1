/**
 * Headless test of the Home dashboard's write paths.
 *
 * Everything the dashboard can change (an expense, an ebanja repayment, a shift
 * cash-up) is exercised against a real (fake) IndexedDB. Each write must leave
 * three rows behind: the business row, an immutable audit row and an outbox
 * operation — otherwise the record is not defensible.
 */
import { indexedDB, IDBKeyRange } from "fake-indexeddb";

(globalThis as any).indexedDB = indexedDB;
(globalThis as any).IDBKeyRange = IDBKeyRange;
(globalThis as any).window = globalThis;
(globalThis as any).localStorage = {
  getItem: () => null, setItem: () => {}, removeItem: () => {},
};
(globalThis as any).crypto ??= { randomUUID: () => "00000000-0000-4000-8000-000000000000" };

let failures = 0;
const ok = (label: string, cond: boolean, detail = "") => {
  console.log(`${cond ? "✅" : "❌"} ${label}${detail ? ` — ${detail}` : ""}`);
  if (!cond) failures += 1;
};

async function main() {
  const { seedDatabase } = await import("../lib/db/seed");
  const { getDb } = await import("../lib/db");
  const { computeShift } = await import("../lib/shifts");
  const { recordExpense, recordCreditPayment, closeShift, openShift } = await import("../lib/db/mutations");

  await seedDatabase(true);
  const db = getDb();
  const business_id = "biz_kampala_central";
  const branch_id = "br_kikuubo";
  const staff = { id: "usr_owner", full_name: "Ssemakula Andrew" };
  const ctx = { business_id, branch_id, staff, role: "owner" as const };

  /* ------------------------------------------------------------------ shift */
  const shifts = await db.shifts.where("branch_id").equals(branch_id).toArray();
  const open = shifts.find((s) => s.status === "open");
  ok("seed created an open shift", Boolean(open));
  ok("seed created flagged shifts", shifts.some((s) => s.status === "flagged"));

  if (!open) throw new Error("no open shift to test");

  const [payments, sales, expenses, movements] = await Promise.all([
    db.payments.where("branch_id").equals(branch_id).toArray(),
    db.sales.toArray(),
    db.expenses.toArray(),
    db.stock_movements.where("branch_id").equals(branch_id).toArray(),
  ]);
  const items = await db.sale_items.toArray();
  const math = computeShift({ shift: open, payments, sales, saleItems: items, movements, expenses });
  ok("open shift computes an expected cash figure", math.expectedCash > 0, `UGX ${math.expectedCash.toLocaleString()}`);
  ok("stock deductions reconcile to sale lines", math.stockGap === 0, `gap ${math.stockGap}`);
  ok("nothing unaccounted for", math.gap === 0, `gap ${math.gap}`);

  /* --------------------------------------------------------------- expense */
  const auditBefore = await db.audit_logs.count();
  const outboxBefore = await db.outbox.count();
  await recordExpense({ ...ctx, category: "transport", description: "Boda to Nakawa", amount: 12_000 });

  const expense = (await db.expenses.toArray()).sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
  const expensePayment = await db.payments.where("expense_id").equals(expense.id).toArray();
  ok("expense row written and pending sync", expense.sync_status === "pending", expense.description);
  ok("expense wrote a matching cash-out payment", expensePayment.length === 1 && expensePayment[0].direction === "out");
  ok("expense wrote an audit row", (await db.audit_logs.count()) === auditBefore + 1);
  ok("expense queued two outbox ops", (await db.outbox.count()) === outboxBefore + 2);

  /* ---------------------------------------------------------------- ebanja */
  const ledger = await db.customers_credit_ledger.toArray();
  const debtorId = ledger.filter((e) => e.balance_after > 0).at(-1)?.customer_id;
  const customer = debtorId ? await db.customers.get(debtorId) : null;
  ok("a debtor exists to repay", Boolean(customer));

  if (customer) {
    const balanceBefore = ledger
      .filter((e) => e.customer_id === customer.id)
      .sort((a, b) => a.occurred_at.localeCompare(b.occurred_at))
      .at(-1)!.balance_after;
    const result = await recordCreditPayment({
      ...ctx,
      customer,
      amount: 50_000,
      method: "mtn_momo",
    });
    const after = (await db.customers_credit_ledger.where("customer_id").equals(customer.id).toArray())
      .sort((a, b) => a.occurred_at.localeCompare(b.occurred_at))
      .at(-1)!;
    ok(
      "repayment reduces the balance by exactly the amount paid",
      result.balance_after === Math.max(0, balanceBefore - 50_000) && after.entry_type === "repayment",
      `${balanceBefore} → ${result.balance_after}`,
    );
    ok("repayment records a cash-in payment", (await db.payments.where("customer_id").equals(customer.id).toArray()).some((p) => p.amount === 50_000 && p.direction === "in"));
  }

  /* ----------------------------------------------------------- close shift */
  const closed = await closeShift({
    ...ctx,
    role: "cashier",
    shift: open,
    expected_cash: math.expectedCash,
    expected_mtn: math.expectedMtn,
    expected_airtel: math.expectedAirtel,
    counted_cash: math.expectedCash - 45_000,
    reason: "Counted twice with the manager, 45,000 missing",
  });

  const reloaded = await db.shifts.get(open.id);
  ok("short cash-up is flagged", closed.status === "flagged" && reloaded?.status === "flagged");
  ok("variance stored as a negative number", reloaded?.cash_variance === -45_000, String(reloaded?.cash_variance));
  ok("cashier close demands manager review", closed.requiresReview === true);

  const varianceAudit = (await db.audit_logs.toArray()).filter(
    (a) => a.action === "cash_variance" && a.record_id === open.id,
  );
  ok("variance written to the immutable audit log", varianceAudit.length === 1);
  ok(
    "audit row names the person and the reason",
    varianceAudit[0]?.actor_name === staff.full_name && (varianceAudit[0]?.reason?.length ?? 0) > 5,
  );

  // A balanced close must NOT be flagged.
  const { id: newShiftId } = await openShift({ ...ctx, opening_float: 100_000 });
  const reopened = (await db.shifts.get(newShiftId))!;
  const balanced = await closeShift({
    ...ctx,
    shift: reopened,
    expected_cash: 100_000,
    expected_mtn: 0,
    expected_airtel: 0,
    counted_cash: 100_000,
  });
  ok("a balanced cash-up closes clean", balanced.status === "closed" && balanced.variance === 0);

  const queue = await db.outbox.where("status").equals("pending").count();
  console.log(`\nqueue after dashboard writes: ${queue} pending ops`);
  console.log(failures === 0 ? "\n✅ dashboard write paths OK" : `\n❌ ${failures} failure(s)`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
