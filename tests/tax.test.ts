/**
 * The tax module, pinned at the points where money goes wrong.
 *
 * Four layers:
 *
 *   1. **Arithmetic** — 18% inside a shelf price is 18/118, not 18%; an exclusive
 *      rule adds its tax; zero-rated and exempt charge nothing but are not the
 *      same number in a return.
 *   2. **Resolution** — product beats category beats business, and the effective
 *      window decides which of two rules applies. A sale in March keeps March's
 *      rate after April's rule is written.
 *   3. **Postings** — one ledger row per rate, not per item; a refund is the same
 *      rows with the sign flipped; the period summary nets them.
 *   4. **Storage** — a v10 phone gains the two stores with its rows intact, and
 *      adding a rule closes the window it supersedes instead of rewriting it.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { indexedDB, IDBKeyRange } from "fake-indexeddb";

(globalThis as unknown as { indexedDB: unknown }).indexedDB = indexedDB;
(globalThis as unknown as { IDBKeyRange: unknown }).IDBKeyRange = IDBKeyRange;
(globalThis as unknown as { window: unknown }).window = globalThis;

const memory = new Map<string, string>();
(globalThis as unknown as { localStorage: unknown }).localStorage = {
  getItem: (key: string) => memory.get(key) ?? null,
  setItem: (key: string, value: string) => void memory.set(key, String(value)),
  removeItem: (key: string) => void memory.delete(key),
  clear: () => memory.clear(),
};

/* -------------------------------------------------------------------------- */
/* 1 · arithmetic                                                              */
/* -------------------------------------------------------------------------- */

test("18% inside a shelf price is 18/118, not 18%", async () => {
  const { computeTax } = await import("../lib/tax/engine.ts");

  const cement = computeTax({ gross: 32_000, rate: 18, basis: "inclusive", tax_class: "standard" });
  assert.equal(cement.tax, 4_881);
  assert.equal(cement.net, 27_119);
  assert.equal(cement.gross, 32_000, "the customer still pays the shelf price");
  assert.equal(cement.net + cement.tax, cement.gross, "the split always adds back up");

  const exclusive = computeTax({ gross: 10_000, rate: 18, basis: "exclusive", tax_class: "standard" });
  assert.equal(exclusive.tax, 1_800);
  assert.equal(exclusive.gross, 11_800, "an exclusive price charges the tax on top");
  assert.equal(exclusive.net, 10_000);

  // A zero-rated supply is taxable at 0%; exempt is outside the net entirely.
  // Both charge nothing, which is why a shop that treats them as one number
  // under-declares its taxable turnover.
  const zero = computeTax({ gross: 5_000, rate: 18, basis: "inclusive", tax_class: "zero_rated" });
  assert.equal(zero.tax, 0);
  assert.equal(zero.tax_class, "zero_rated");
  const exempt = computeTax({ gross: 5_000, rate: 18, basis: "inclusive", tax_class: "exempt" });
  assert.equal(exempt.tax, 0);
  assert.equal(exempt.tax_class, "exempt");

  // A nonsense rate never invents tax.
  assert.equal(computeTax({ gross: 1_000, rate: -5, basis: "inclusive", tax_class: "standard" }).tax, 0);
  assert.equal(computeTax({ gross: 1_000, rate: 500, basis: "inclusive", tax_class: "standard" }).rate, 100);
});

test("rounding is per line, so a line is what a refund reverses", async () => {
  const { computeTax } = await import("../lib/tax/engine.ts");
  const lines = [100, 100, 100].map((gross) =>
    computeTax({ gross, rate: 18, basis: "inclusive", tax_class: "standard" }),
  );
  const perLine = lines.reduce((sum, l) => sum + l.tax, 0);
  const wholeBasket = computeTax({ gross: 300, rate: 18, basis: "inclusive", tax_class: "standard" }).tax;
  // Both are defensible; the module picks the line, because the line is the unit
  // a refund, a credit note and a stock return all operate on.
  assert.equal(perLine, 45, "15 + 15 + 15, each rounded on its own");
  assert.equal(wholeBasket, 46, "one rounding over the basket would have been 46");
  for (const line of lines) assert.equal(line.net + line.tax, line.gross);
});

/* -------------------------------------------------------------------------- */
/* 2 · resolution                                                              */
/* -------------------------------------------------------------------------- */

const rule = (over: Partial<Record<string, unknown>> & { id: string }) =>
  ({
    scope: "business",
    scope_id: null,
    tax_class: "standard",
    rate: 18,
    basis: "inclusive",
    effective_from: "2024-01-01",
    effective_to: null,
    is_active: true,
    ...over,
  }) as unknown as import("../lib/tax/engine.ts").TaxRuleLike;

test("product beats category beats business, and the window decides", async () => {
  const { resolveTaxRule } = await import("../lib/tax/engine.ts");

  const rules = [
    rule({ id: "biz", scope: "business", scope_id: null, rate: 18 }),
    rule({ id: "cat", scope: "category", scope_id: "cat_agro", tax_class: "zero_rated", rate: 0 }),
    rule({ id: "prod", scope: "product", scope_id: "prd_seed", tax_class: "exempt", rate: 0 }),
  ];

  const seed = resolveTaxRule(rules, { at: "2025-06-01", productId: "prd_seed", categoryId: "cat_agro" });
  assert.equal(seed?.id, "prod", "the product exception wins");
  const fertiliser = resolveTaxRule(rules, { at: "2025-06-01", productId: "prd_fert", categoryId: "cat_agro" });
  assert.equal(fertiliser?.id, "cat", "no product rule: the category decides");
  const soap = resolveTaxRule(rules, { at: "2025-06-01", productId: "prd_soap", categoryId: "cat_home" });
  assert.equal(soap?.id, "biz", "nothing more specific: the business default");

  // A rate change is a new window, not an edit. The old sale keeps the old rate.
  const changed = [
    rule({ id: "old", effective_from: "2024-01-01", effective_to: "2025-03-31", rate: 18 }),
    rule({ id: "new", effective_from: "2025-04-01", rate: 20 }),
  ];
  assert.equal(resolveTaxRule(changed, { at: "2025-03-31T23:00:00" })?.rate, 18, "the last day of the old window is inclusive");
  assert.equal(resolveTaxRule(changed, { at: "2025-04-01T00:30:00" })?.rate, 20, "the first day of the new window");
  assert.equal(resolveTaxRule([{ ...rule({ id: "off", is_active: false }) }], { at: "2025-06-01" }), null);
});

test("the answer never depends on array order", async () => {
  const { resolveTaxRule } = await import("../lib/tax/engine.ts");
  const a = rule({ id: "aaa", effective_from: "2025-01-01", rate: 18 });
  const b = rule({ id: "bbb", effective_from: "2025-01-01", rate: 20 });
  assert.equal(resolveTaxRule([a, b], { at: "2025-02-01" })?.id, "aaa");
  assert.equal(resolveTaxRule([b, a], { at: "2025-02-01" })?.id, "aaa");
});

/* -------------------------------------------------------------------------- */
/* 3 · applying and posting                                                    */
/* -------------------------------------------------------------------------- */

test("a shop with no configuration keeps its old per-product rates", async () => {
  const { lineTax, priceBasket } = await import("../lib/tax/apply.ts");

  const untaxed = lineTax({ product: { id: "p1", tax_rate: 0, vat_class: "standard" }, entered: 5_000 }, [], "2025-06-01");
  assert.equal(untaxed.breakdown.tax, 0, "a duka that never registered is not given 18%");
  assert.equal(untaxed.rule_id, null);

  const taxed = lineTax({ product: { id: "p2", tax_rate: 18, vat_class: "standard" }, entered: 5_900 }, [], "2025-06-01");
  assert.equal(taxed.breakdown.tax, 900, "the product's own rate, priced inclusive");
  assert.equal(taxed.breakdown.gross, 5_900, "the bill is unchanged");

  // Configured rules exist but none covers this product: the product still wins,
  // so adding one category rule cannot silently re-rate the whole shop.
  const rules = [rule({ id: "cat", scope: "category", scope_id: "cat_agro", tax_class: "zero_rated", rate: 0 })];
  const other = lineTax({ product: { id: "p3", category_id: "cat_home", tax_rate: 0 }, entered: 3_000 }, rules, "2025-06-01");
  assert.equal(other.breakdown.tax, 0);

  const basket = priceBasket(
    [
      { product: { id: "a", category_id: "cat_agro", tax_rate: 18 }, entered: 10_000 },
      { product: { id: "b", category_id: "cat_home", tax_rate: 0 }, entered: 4_000 },
    ],
    rules,
    "2025-06-01",
  );
  assert.equal(basket.net + basket.tax, basket.gross);
  assert.equal(basket.gross, 14_000, "zero-rated and untaxed lines still add to the bill");
});

test("postings collapse per rate and a refund flips the sign", async () => {
  const { priceBasket, basketPostings } = await import("../lib/tax/apply.ts");

  const rules = [
    rule({ id: "biz", rate: 18 }),
    rule({ id: "agro", scope: "category", scope_id: "cat_agro", tax_class: "zero_rated", rate: 0 }),
  ];
  const basket = priceBasket(
    [
      { product: { id: "cement", category_id: "cat_home" }, entered: 32_000 },
      { product: { id: "sand", category_id: "cat_home" }, entered: 18_000 },
      { product: { id: "fert", category_id: "cat_agro" }, entered: 40_000 },
    ],
    rules,
    "2025-06-01",
  );

  const postings = basketPostings(basket);
  assert.equal(postings.length, 2, "one row per class/rate, not per item");
  const standard = postings.find((p) => p.tax_class === "standard")!;
  assert.equal(standard.net, 50_000 - 7_627, "net of both taxed lines");
  assert.equal(standard.tax, 7_627);
  assert.equal(standard.gross, 50_000);
  assert.equal(standard.direction, "output");
  const zero = postings.find((p) => p.tax_class === "zero_rated")!;
  assert.equal(zero.tax, 0);
  assert.equal(zero.net, 40_000);
  // Both taxed lines resolved through the same rule, so the row can name it.
  assert.equal(standard.rule_id, "biz");

  const reversed = basketPostings(basket, -1);
  assert.equal(reversed.reduce((s, p) => s + p.tax, 0), -7_627);
  assert.equal(reversed.reduce((s, p) => s + p.gross, 0), -90_000);
});

test("a period summary nets refunds and input tax into one payable", async () => {
  const { summarisePostings } = await import("../lib/tax/engine.ts");

  const at = (day: string) => `${day}T10:00:00.000Z`;
  const postings = [
    { direction: "output" as const, tax_class: "standard" as const, rate: 18, net: 100_000, tax: 18_000, gross: 118_000, posted_at: at("2026-03-03"), source_type: "sale" as const },
    { direction: "output" as const, tax_class: "zero_rated" as const, rate: 0, net: 60_000, tax: 0, gross: 60_000, posted_at: at("2026-03-04"), source_type: "sale" as const },
    { direction: "output" as const, tax_class: "exempt" as const, rate: 0, net: 10_000, tax: 0, gross: 10_000, posted_at: at("2026-03-04"), source_type: "sale" as const },
    // A March sale refunded in March.
    { direction: "output" as const, tax_class: "standard" as const, rate: 18, net: -20_000, tax: -3_600, gross: -23_600, posted_at: at("2026-03-20"), source_type: "refund" as const },
    { direction: "input" as const, tax_class: "standard" as const, rate: 18, net: 40_000, tax: 7_200, gross: 47_200, posted_at: at("2026-03-10"), source_type: "purchase" as const },
    // Outside the window: must not be counted.
    { direction: "output" as const, tax_class: "standard" as const, rate: 18, net: 500_000, tax: 90_000, gross: 590_000, posted_at: at("2026-04-01"), source_type: "sale" as const },
  ];

  const summary = summarisePostings(postings, {
    from: new Date("2026-03-01T00:00:00"),
    to: new Date("2026-03-31T23:59:59.999"),
  });

  assert.equal(summary.postings, 5);
  assert.equal(summary.taxableNet, 80_000, "the refund reduced taxable turnover");
  assert.equal(summary.zeroRatedNet, 60_000);
  assert.equal(summary.exemptNet, 10_000);
  assert.equal(summary.outputTax, 14_400, "18,000 less the 3,600 refunded");
  assert.equal(summary.refunds, 3_600, "refunds are also reported as their own figure");
  assert.equal(summary.inputTax, 7_200);
  assert.equal(summary.netPayable, 7_200);
  assert.equal(summary.byRate.length, 3);
});

test("a local month boundary is local, not UTC", async () => {
  const { periodRange, toDay, monthKey } = await import("../lib/tax/engine.ts");

  // Kampala is UTC+3: 00:30 on 1 March local is still February in UTC. The day
  // must be March, or a rate that starts on 1 March would be applied late.
  const earlyMarch = new Date(2026, 2, 1, 0, 30, 0);
  assert.equal(toDay(earlyMarch), "2026-03-01");
  assert.equal(monthKey(earlyMarch), "2026-03");

  const march = periodRange("month", new Date(2026, 2, 17, 12, 0, 0));
  assert.equal(toDay(march.from), "2026-03-01");
  assert.equal(toDay(march.to), "2026-03-31");
  assert.equal(march.from.getHours(), 0);

  // A Monday-start week, which is how a Ugandan trading week reads.
  const week = periodRange("week", new Date(2026, 2, 18, 12, 0, 0)); // Wednesday
  assert.equal(toDay(week.from), "2026-03-16");
  assert.equal(toDay(week.to), "2026-03-22");

  const quarter = periodRange("quarter", new Date(2026, 4, 2, 9, 0, 0));
  assert.equal(toDay(quarter.from), "2026-04-01");
  assert.equal(toDay(quarter.to), "2026-06-30");
});

test("the CSV quotes a shop name with a comma and never a number", async () => {
  const { taxReportCsv } = await import("../lib/tax/report.ts");
  const { summarisePostings } = await import("../lib/tax/engine.ts");
  const { csvCell } = await import("../lib/tax/report.ts");

  assert.equal(csvCell('Kikuubo & Sons, Ltd'), '"Kikuubo & Sons, Ltd"');
  assert.equal(csvCell('He said "no"'), '"He said ""no"""');
  assert.equal(csvCell(118000), "118000");

  const summary = summarisePostings(
    [
      { direction: "output", tax_class: "standard", rate: 18, net: 100_000, tax: 18_000, gross: 118_000, posted_at: "2026-03-03T10:00:00.000Z", source_type: "sale" },
      { direction: "input", tax_class: "standard", rate: 18, net: 40_000, tax: 7_200, gross: 47_200, posted_at: "2026-03-10T10:00:00.000Z", source_type: "purchase" },
    ],
    { from: new Date("2026-03-01T00:00:00"), to: new Date("2026-03-31T23:59:59.999") },
  );

  const csv = taxReportCsv(
    {
      business_name: "Kikuubo & Sons, Ltd",
      period_label: "March 2026",
      from: "2026-03-01",
      to: "2026-03-31",
      generated_at: "2026-04-01T08:00:00.000Z",
      generated_by: "Nakato",
    },
    summary,
  );

  assert.ok(csv.includes('"Kikuubo & Sons, Ltd"'), "the shop name stays one cell");
  assert.ok(csv.includes("Net tax payable,,,10800"), "the figure an accountant files is in the file");
  assert.ok(csv.includes("Standard-rated,18,100000,18000,118000"), "one line per rate, unquoted numbers");
  const rows = csv.split("\r\n");
  for (const row of rows) {
    if (!row || row.startsWith("Tax report")) continue;
    assert.equal(row.split(",").length >= 2, true, "every row is comma-separated and non-empty");
  }
});

/* -------------------------------------------------------------------------- */
/* 4 · storage                                                                 */
/* -------------------------------------------------------------------------- */

test("a v10 phone gains the tax stores and keeps every row", async () => {
  const { default: Dexie } = await import("dexie");
  const { DB_NAME, STORES_V10, SCHEMA_VERSION } = await import("../lib/db/schema.ts");

  const v10 = new Dexie(DB_NAME);
  v10.version(10).stores(STORES_V10);
  await v10.open();
  await v10.table("businesses").put({ id: "biz_1", name: "Nakawa Provisions", category: "retail", settings: {} });
  await v10.table("sales").put({ id: "sale_1", business_id: "biz_1", receipt_no: "0001", tax_total: 900 });
  v10.close();

  const { HaxDatabase } = await import("../lib/db/index.ts");
  const db = new HaxDatabase();
  await db.open();

  assert.equal(db.verno, SCHEMA_VERSION);
  assert.ok(SCHEMA_VERSION >= 11);
  assert.equal(await db.businesses.count(), 1);
  assert.equal(await db.sales.count(), 1);
  assert.equal((await db.sales.get("sale_1"))?.tax_total, 900, "an old sale keeps the tax it charged");
  assert.equal(await db.tax_rules.count(), 0, "the rules start empty");
  assert.equal(await db.tax_postings.count(), 0, "and so does the ledger");
  db.close();
  await Dexie.delete(DB_NAME);
});

test("adding a rate closes the window it supersedes and never rewrites it", async () => {
  const { HaxDatabase } = await import("../lib/db/index.ts");
  const db = new HaxDatabase();
  await db.open();
  await db.businesses.put({
    id: "biz_tax",
    name: "Nakawa Provisions",
    category: "retail",
    settings: {},
  } as never);

  const { createTaxRule, listTaxRules, loadTaxRules, invalidateTaxRules, TaxError } = await import("../lib/db/tax.ts");
  invalidateTaxRules();

  const ctx = {
    business_id: "biz_tax",
    branch_id: "br_1",
    staff: { id: "usr_1", full_name: "Nakato" },
    role: "owner" as const,
  };

  const first = await createTaxRule({
    ctx,
    input: {
      name: "VAT 18%",
      scope: "business",
      scope_id: null,
      tax_class: "standard",
      rate: 18,
      basis: "inclusive",
      effective_from: "2026-01-01",
    },
  });

  // A cashier cannot configure tax at all.
  await assert.rejects(
    createTaxRule({
      ctx: { ...ctx, role: "cashier" },
      input: { ...first, name: "Cashier rate", scope: "business", scope_id: null, effective_from: "2026-02-01" },
    }),
    (err: unknown) => err instanceof TaxError && err.code === "permission",
  );

  const second = await createTaxRule({
    ctx,
    input: {
      name: "VAT 20%",
      scope: "business",
      scope_id: null,
      tax_class: "standard",
      rate: 20,
      basis: "inclusive",
      effective_from: "2026-04-01",
    },
  });

  const rules = await listTaxRules("biz_tax");
  assert.equal(rules.length, 2, "the old rule is kept, not replaced");
  const old = rules.find((r) => r.id === first.id)!;
  assert.equal(old.effective_to, "2026-03-31", "it ends the day before the new one starts");
  assert.equal(old.rate, 18, "and its rate is untouched");
  assert.equal(second.effective_to, null);

  // Back-dating over a window the shop already traded in is refused.
  await assert.rejects(
    createTaxRule({
      ctx,
      input: {
        name: "VAT 17%",
        scope: "business",
        scope_id: null,
        tax_class: "standard",
        rate: 17,
        basis: "inclusive",
        effective_from: "2026-02-01",
      },
    }),
    (err: unknown) => err instanceof TaxError && err.code === "conflict",
  );

  // The cache the till reads is invalidated by the write, not by a timer.
  const live = await loadTaxRules("biz_tax");
  assert.equal(live.length, 2);
  assert.equal(live.find((r) => r.id === first.id)?.effective_to, "2026-03-31");

  // The audit trail says who changed what, both states, and why it matters.
  const audits = await db.audit_logs.where("business_id").equals("biz_tax").toArray();
  assert.equal(audits.length, 2);
  assert.ok(audits.every((a) => a.action === "tax_rule_change"));
  assert.equal(await db.outbox.count(), 3, "new rule, closed rule, plus nothing lost");

  db.close();
  const { default: Dexie } = await import("dexie");
  const { DB_NAME } = await import("../lib/db/schema.ts");
  await Dexie.delete(DB_NAME);
});
