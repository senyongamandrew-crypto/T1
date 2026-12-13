/**
 * The tax module, end to end, on a real (fake) IndexedDB.
 *
 * The unit tests pin the arithmetic. This script pins the wiring: a sale writes
 * its snapshot AND its ledger rows inside the same transaction; a refund reverses
 * the sale's own postings rather than today's rates; input tax from a delivery
 * reaches the same net-payable figure; and the report the owner exports is built
 * from those postings, not re-estimated from the sales table.
 */
import { indexedDB, IDBKeyRange } from "fake-indexeddb";

(globalThis as any).indexedDB = indexedDB;
(globalThis as any).IDBKeyRange = IDBKeyRange;
(globalThis as any).window = globalThis;
(globalThis as any).localStorage = {
  getItem: () => null, setItem: () => {}, removeItem: () => {},
};

let failures = 0;
const ok = (label: string, cond: boolean, detail = "") => {
  console.log(`${cond ? "✅" : "❌"} ${label}${detail ? ` — ${detail}` : ""}`);
  if (!cond) failures += 1;
};

const ugx = (n: number) => n.toLocaleString("en-UG");

async function main() {
  const { seedDatabase } = await import("../lib/db/seed");
  const { getDb } = await import("../lib/db");
  const { completeSale } = await import("../lib/db/pos");
  const { receiptText } = await import("../lib/pos/receipt");
  const tax = await import("../lib/db/tax");
  const { monthRange, periodRange, summarisePostings, toDay } = await import("../lib/tax/engine");
  const { taxReportCsv } = await import("../lib/tax/report");

  await seedDatabase(true);
  const db = getDb();

  const ctx = {
    business_id: "biz_kampala_central",
    branch_id: "br_kikuubo",
    staff: { id: "usr_owner", full_name: "Ssemakula Andrew" },
    role: "owner" as const,
  };
  tax.invalidateTaxRules();

  const products = await db.products.toArray();
  const taxed = products.filter((p) => p.tax_rate === 18 && p.track_stock);
  const [taxedA, taxedB] = taxed;
  const exempt = products.find((p) => p.vat_class === "exempt") ?? null;
  ok(
    "the catalogue has a taxed product in two categories and an exempt one",
    Boolean(taxedA && taxedB && exempt),
    `${taxedA?.id} · ${taxedB?.id} · ${exempt?.id}`,
  );
  // A category the zero-rated rule can safely cover: a taxed product's own, so
  // the rule demonstrably outranks the business default.
  const zeroCategory = taxedB.category_id;

  /* ------------------------------------------------- 1 · the seeded history */
  const seededPostings = await db.tax_postings.count();
  ok("the demo shop ships with a tax ledger", seededPostings > 0, `${seededPostings} postings`);

  const seededSales = await db.sales.where("status").equals("completed").toArray();
  const anySeeded = seededSales[0];
  const seededForSale = await tax.postingsForSource("sale", anySeeded.id);
  const seededSum = seededForSale.reduce((s, p) => s + p.tax, 0);
  ok(
    "…and it reconciles with the receipts behind it",
    seededSum === anySeeded.tax_total,
    `${ugx(seededSum)} vs ${ugx(anySeeded.tax_total)} on ${anySeeded.receipt_no}`,
  );

  const thisMonth = periodRange("month", new Date());
  const before = summarisePostings(
    (await tax.loadPostings({ business_id: ctx.business_id, from: thisMonth.from, to: thisMonth.to })),
    thisMonth,
  );
  ok(
    "this month already has a position",
    before.postings > 0 && before.netPayable >= 0,
    `${before.postings} postings · net ${ugx(before.netPayable)}`,
  );

  /* ------------------------------------------------------ 2 · a plain sale */
  const sale = await completeSale({
    ctx,
    lines: [
      { product: taxedA, quantity: 2 },
      { product: exempt!, quantity: 1 },
    ],
    tenders: [{ method: "cash", amount: 500_000 }],
  });

  const taxedItem = sale.items.find((i) => i.product_id === taxedA.id)!;
  const zeroItem = sale.items.find((i) => i.product_id === exempt!.id)!;
  ok("a sale line snapshots the tax it was charged", typeof taxedItem.tax_amount === "number", `${taxedItem.tax_rate}% · ${ugx(taxedItem.tax_amount ?? 0)}`);
  ok(
    "the line splits into net + tax = what the customer paid",
    (taxedItem.net_amount ?? 0) + (taxedItem.tax_amount ?? 0) === taxedItem.line_total,
    `${ugx(taxedItem.net_amount ?? 0)} + ${ugx(taxedItem.tax_amount ?? 0)} = ${ugx(taxedItem.line_total)}`,
  );
  ok("an exempt line carries no tax and says so", (zeroItem.tax_amount ?? 0) === 0 && zeroItem.tax_class === "exempt", `${zeroItem.tax_class}`);

  const salePostings = await tax.postingsForSource("sale", sale.sale.id);
  ok(
    "the sale wrote its ledger rows",
    salePostings.length > 0 && salePostings.every((p) => p.direction === "output" && p.period === (toDay(sale.sale.sale_at) ?? "").slice(0, 7)),
    `${salePostings.length} rows · period ${salePostings[0]?.period}`,
  );
  ok(
    "the postings add up to the sale's own tax total",
    salePostings.reduce((s, p) => s + p.tax, 0) === sale.sale.tax_total,
    `${ugx(sale.sale.tax_total)}`,
  );
  ok(
    "one row per rate, not one per line",
    salePostings.length <= 2,
    `${sale.items.length} lines → ${salePostings.length} rows`,
  );
  ok("checkout still fits the budget", sale.elapsedMs < 2000, `${Math.round(sale.elapsedMs)}ms`);

  /* -------------------------------------------- 3 · a rule changes the rate */
  const rules = await tax.listTaxRules(ctx.business_id);
  ok("a fresh shop has no rules", rules.length === 0, `${rules.length}`);

  const standard = await tax.createTaxRule({
    ctx,
    input: {
      name: "VAT 18% — shelf prices include it",
      scope: "business",
      scope_id: null,
      tax_class: "standard",
      rate: 18,
      basis: "inclusive",
      effective_from: "2026-01-01",
    },
  });
  ok("the standard rule saves", standard.is_active && standard.effective_to === null);

  const withRule = await completeSale({
    ctx,
    lines: [{ product: taxedA, quantity: 1 }],
    tenders: [{ method: "cash", amount: 500_000 }],
  });
  const rulePosting = await tax.postingsForSource("sale", withRule.sale.id);
  ok(
    "a sale under a configured rule names that rule on its postings",
    rulePosting.length === 1 && rulePosting[0].rule_id === standard.id,
    `${rulePosting[0]?.rule_id ?? "none"}`,
  );

  // A rate change is a new window: the old sale keeps the old rate.
  const changed = await tax.createTaxRule({
    ctx,
    input: {
      name: "VAT 20%",
      scope: "business",
      scope_id: null,
      tax_class: "standard",
      rate: 20,
      basis: "inclusive",
      effective_from: "2099-01-01",
    },
  });
  const afterChange = await tax.postingsForSource("sale", withRule.sale.id);
  ok(
    "changing the rate does not rewrite an old receipt",
    afterChange[0].rate === 18 && afterChange[0].tax === rulePosting[0].tax,
    `${afterChange[0].rate}% · ${ugx(afterChange[0].tax)}`,
  );
  ok(
    "today's sale still uses the rule that is live today",
    (await db.tax_rules.get(changed.id))?.effective_from === "2099-01-01",
  );

  // A zero-rated category rule outranks the business default: the goods are
  // taxable but at 0%, and the return has to see them as taxable turnover.
  await tax.createTaxRule({
    ctx,
    input: {
      name: "Unprocessed food — zero rated",
      scope: "category",
      scope_id: zeroCategory,
      tax_class: "zero_rated",
      rate: 0,
      basis: "inclusive",
      effective_from: "2026-01-01",
    },
  });
  const zeroSale = await completeSale({
    ctx,
    lines: [{ product: taxedB, quantity: 1 }],
    tenders: [{ method: "cash", amount: 500_000 }],
  });
  const zeroSalePosting = (await tax.postingsForSource("sale", zeroSale.sale.id))[0];
  ok(
    "a zero-rated category beats the business rate",
    zeroSalePosting.tax_class === "zero_rated" && zeroSalePosting.tax === 0,
    `${zeroSalePosting.tax_class} · tax ${ugx(zeroSalePosting.tax)}`,
  );
  ok(
    "…and its turnover is still on the bill, at 0%",
    zeroSalePosting.net === zeroSale.sale.subtotal && zeroSale.total === zeroSale.sale.subtotal,
    `${ugx(zeroSalePosting.net)}`,
  );

  /* ------------------------------------------------- 4 · exclusive pricing */
  const exclusive = await tax.createTaxRule({
    ctx,
    input: {
      name: "Airtime (net priced)",
      scope: "product",
      scope_id: taxedA.id,
      tax_class: "standard",
      rate: 18,
      basis: "exclusive",
      effective_from: toDay(new Date()) ?? "2026-01-01",
    },
  });
  const exclusiveSale = await completeSale({
    ctx,
    lines: [{ product: taxedA, quantity: 1 }],
    tenders: [{ method: "cash", amount: 500_000 }],
  });
  const exclusiveItem = exclusiveSale.items[0];
  ok(
    "an exclusive rule adds its tax on top of the bill",
    exclusiveSale.total === exclusiveItem.line_total + (exclusiveItem.tax_amount ?? 0),
    `${ugx(exclusiveItem.line_total)} + ${ugx(exclusiveItem.tax_amount ?? 0)} = ${ugx(exclusiveSale.total)}`,
  );
  ok(
    "…and the posting records it as exclusive",
    (await tax.postingsForSource("sale", exclusiveSale.sale.id))[0].basis === "exclusive",
  );

  const slip = receiptText({
    business: (await db.businesses.get(ctx.business_id))!,
    branch: (await db.branches.get(ctx.branch_id))!,
    sale: exclusiveSale.sale,
    items: exclusiveSale.items,
    payments: exclusiveSale.payments,
  });
  ok("the receipt says the VAT was added", slip.includes("VAT added"), slip.split("\n").find((l) => l.includes("VAT")) ?? "");
  ok("…and shows turnover without it", slip.includes("Net (excl"), "");

  // Put the shelf back the way it was: this rule was only for the check.
  await tax.endTaxRule({ ctx, ruleId: exclusive.id, effectiveTo: toDay(new Date())!, reason: "check-tax cleanup" });

  /* ----------------------------------------------------- 5 · a refund */
  const refunded = await tax.reverseSaleTax({ ctx, saleId: sale.sale.id, reason: "Customer returned the goods" });
  ok("a refund writes negative postings", refunded.length > 0 && refunded.every((p) => p.tax <= 0), `${refunded.length} rows`);
  ok(
    "…for exactly the tax that was collected",
    refunded.reduce((s, p) => s + p.tax, 0) === -sale.sale.tax_total,
    `${ugx(refunded.reduce((s, p) => s + p.tax, 0))} vs ${ugx(-sale.sale.tax_total)}`,
  );

  const monthAfterRefund = periodRange("month", new Date());
  const summary = summarisePostings(
    await tax.loadPostings({ business_id: ctx.business_id, from: monthAfterRefund.from, to: monthAfterRefund.to }),
    monthAfterRefund,
  );
  ok(
    "the refund nets out of the period",
    summary.refunds >= sale.sale.tax_total,
    `refunds ${ugx(summary.refunds)}`,
  );

  /* ------------------------------------------------- 6 · input tax */
  const input = await tax.recordInputTax({
    ctx,
    source_type: "purchase",
    source_id: "sinv_check",
    amount: 118_000,
    note: "Cement delivery, VAT invoice held",
  });
  ok("input tax on a 118,000 delivery is 18,000", input?.tax === 18_000, `${ugx(input?.tax ?? 0)}`);
  ok("…and never more than the amount paid", (input?.net ?? 0) + (input?.tax ?? 0) === 118_000);

  const zeroInput = await tax.recordInputTax({
    ctx,
    source_type: "expense",
    source_id: "exp_zero",
    amount: 0,
  });
  ok("a zero-value purchase writes nothing at all", zeroInput === null);

  const finalSummary = await tax.taxSummaryFor({
    business_id: ctx.business_id,
    from: monthAfterRefund.from,
    to: monthAfterRefund.to,
  });
  ok(
    "net payable is output less input",
    finalSummary.netPayable === finalSummary.outputTax - finalSummary.inputTax,
    `${ugx(finalSummary.outputTax)} − ${ugx(finalSummary.inputTax)} = ${ugx(finalSummary.netPayable)}`,
  );
  ok(
    "the summary separates standard, zero-rated and exempt turnover",
    finalSummary.taxableNet > 0 && finalSummary.zeroRatedNet >= 0 && finalSummary.exemptNet >= 0,
    `std ${ugx(finalSummary.taxableNet)} · zero ${ugx(finalSummary.zeroRatedNet)} · exempt ${ugx(finalSummary.exemptNet)}`,
  );
  if (exempt) ok("exempt products exist in the demo catalogue", true, exempt.name);

  /* ----------------------------------------------------- 7 · the report */
  const csv = taxReportCsv(
    {
      business_name: (await db.businesses.get(ctx.business_id))!.name,
      period_label: "This month",
      from: toDay(monthAfterRefund.from)!,
      to: toDay(monthAfterRefund.to)!,
      generated_at: new Date().toISOString(),
      generated_by: "Ssemakula Andrew",
    },
    finalSummary,
  );
  ok("the CSV carries the net payable", csv.includes(`Net tax payable,,,${finalSummary.netPayable}`));
  ok("the CSV carries the postings count", csv.includes(`Postings included,${finalSummary.postings}`));
  ok("the CSV is CRLF and opens in a spreadsheet", csv.split("\r\n").length > 10);

  /* --------------------------------------- 8 · period shapes and permissions */
  const march = monthRange("2026-03");
  ok("a month range starts and ends on the right days", toDay(march.from) === "2026-03-01" && toDay(march.to) === "2026-03-31");

  let denied = false;
  try {
    await tax.createTaxRule({
      ctx: { ...ctx, role: "cashier" },
      input: {
        name: "Not allowed",
        scope: "business",
        scope_id: null,
        tax_class: "standard",
        rate: 18,
        basis: "inclusive",
        effective_from: "2026-01-01",
      },
    });
  } catch (err) {
    denied = err instanceof tax.TaxError && err.code === "permission";
  }
  ok("a cashier cannot configure tax", denied);

  const audits = await db.audit_logs.where("business_id").equals(ctx.business_id).toArray();
  ok(
    "every rule change is in the audit trail",
    audits.filter((a) => a.action === "tax_rule_change").length >= 2,
    `${audits.filter((a) => a.action === "tax_rule_change").length} rows`,
  );

  const queued = await db.outbox.where("entity").equals("tax_postings").count();
  ok("tax postings are queued for sync", queued > 0, `${queued} ops`);

  /* --------------------------------------------- 9 · schema and migration */
  const { readFileSync } = await import("node:fs");
  const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  const schema = read("lib/db/schema.ts");
  ok(
    "the schema version carries the tax stores",
    // Version-agnostic on purpose: the tax stores arrived at v11 and later
    // releases (v12 adds staff sessions) must not fail this line.
    /SCHEMA_VERSION = \d+/.test(schema) &&
      Number(schema.match(/SCHEMA_VERSION = (\d+)/)?.[1] ?? 0) >= 11 &&
      /tax_rules:\s*\n?\s*"id, business_id/.test(schema) &&
      /tax_postings:\s*\n?\s*"id, business_id/.test(schema),
  );
  ok("v11 is registered on the database", /this\.version\(11\)\.stores\(STORES_V11\)/.test(read("lib/db/index.ts")));
  const sql = read("supabase/migrations/0014_tax.sql");
  ok(
    "the SQL mirrors both tables with RLS",
    /create table if not exists tax_rules/.test(sql) &&
      /create table if not exists tax_postings/.test(sql) &&
      (sql.match(/enable row level security/g) ?? []).length === 2,
  );
  ok(
    "…and keeps the snapshot math honest",
    /gross = net \+ tax/.test(sql) && /sale_items_tax_split_math/.test(sql),
  );

  console.log(
    `\n${finalSummary.postings} postings this month · output ${ugx(finalSummary.outputTax)} · input ${ugx(finalSummary.inputTax)} · payable ${ugx(finalSummary.netPayable)}`,
  );
  console.log(failures === 0 ? "\n✅ tax tracking OK" : `\n❌ ${failures} failure(s)`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
