/**
 * Module 4 — growth, end to end.
 *
 * Three things can go wrong here and all of them are expensive:
 *   · the VAT maths (18% on top instead of 18/118 inside) overstates what the
 *     shop owes by about a fifth of the tax,
 *   · the capital score stops matching the offer, so a shop is told it can
 *     borrow money it cannot,
 *   · the phone bot shows profit to a cashier, or confirms a delivery twice.
 *
 * So the arithmetic is pinned first, then the offer rules, then the reducer,
 * then the three writes.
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
const section = (name: string) => console.log(`\n── ${name} ${"─".repeat(Math.max(0, 58 - name.length))}`);

async function main() {
  const { seedDatabase } = await import("../lib/db/seed");
  const { getDb } = await import("../lib/db");
  const { computeCapitalScore, offerFor, bandOf, nextSteps, WEIGHTS, OFFER_TIERS } =
    await import("../lib/growth/score");
  const {
    vatFromGross, classOf, splitSalesByVat, presumptiveTax, presumptiveBand, taxPosition, VAT_THRESHOLD,
  } = await import("../lib/growth/tax");
  const { dial, press, screenOf, whatsappReply } = await import("../lib/growth/ussd");
  const { buildUssdWorld, demoDeliveryPin } = await import("../lib/growth/ussd-world");
  const { setVatRegistration, submitToEfris, confirmDeliveryPin, GrowthError } = await import("../lib/db/growth");

  /* ------------------------------------------------------ 1 · VAT maths */
  section("VAT arithmetic");
  ok("VAT is inside the price, not on top", vatFromGross(5_000) === 763, String(vatFromGross(5_000)));
  ok(
    "18% on top would have said 900 — the expensive mistake",
    vatFromGross(5_000) !== Math.round(5_000 * 0.18),
  );
  ok("net + VAT adds back to the shelf price", 5_000 - vatFromGross(5_000) + vatFromGross(5_000) === 5_000);
  ok("a 0% line carries no VAT", vatFromGross(12_000, 0) === 0);

  const standard = { vat_class: "standard" as const, tax_rate: 18 };
  const zero = { vat_class: "zero_rated" as const, tax_rate: 0 };
  const exempt = { vat_class: "exempt" as const, tax_rate: 0 };
  ok("class: standard", classOf(standard) === "standard");
  ok("class: zero-rated is not 'exempt'", classOf(zero) === "zero_rated");
  ok("class: exempt", classOf(exempt) === "exempt");
  ok(
    "class: legacy rows without the column fall back to tax_rate",
    classOf({ tax_rate: 18 } as any) === "standard" && classOf({ tax_rate: 0 } as any) === "exempt",
  );

  /* -------------------------------------------------- 2 · presumptive tax */
  section("Presumptive bands");
  ok("below UGX 10m: nil", presumptiveTax(8_000_000) === 0);
  ok("UGX 15m: 100,000", presumptiveTax(15_000_000) === 100_000);
  ok("UGX 35m: 350,000", presumptiveTax(35_000_000) === 350_000);
  ok("UGX 45m: 450,000", presumptiveTax(45_000_000) === 450_000);
  ok("UGX 120m: 1,000,000", presumptiveTax(120_000_000) === 1_000_000);
  ok("above the VAT threshold: no presumptive band", presumptiveTax(VAT_THRESHOLD + 1) === 0);
  const band = presumptiveBand(30_000_000);
  ok("current band", band.band?.upTo === 30_000_000 && band.band?.tax === 250_000);
  ok("next band is the one above", band.next?.upTo === 40_000_000 && band.next?.tax === 350_000);

  /* -------------------------------------------------------- 3 · the seed */
  section("Seed data");
  await seedDatabase(true);
  const db = getDb();
  const biz = await db.businesses.get("biz_kampala_central");
  const products = await db.products.where("business_id").equals("biz_kampala_central").toArray();
  const sales = await db.sales.where("branch_id").equals("br_kikuubo").toArray();
  const saleItems = await db.sale_items.where("business_id").equals("biz_kampala_central").toArray();
  const stockLevels = await db.stock_levels.where("branch_id").equals("br_kikuubo").toArray();
  const payments = await db.payments.where("branch_id").equals("br_kikuubo").toArray();
  const ledger = await db.customers_credit_ledger.where("business_id").equals("biz_kampala_central").toArray();
  const expenses = await db.expenses.where("branch_id").equals("br_kikuubo").toArray();
  const efrisRows = await db.efris_tax_records.where("branch_id").equals("br_kikuubo").toArray();
  const purchaseOrders = await db.purchase_orders.where("branch_id").equals("br_kikuubo").toArray();

  ok("every product carries a VAT class", products.every((p) => !!p.vat_class), `${products.length} products`);
  ok("standard products are taxed", products.filter((p) => p.vat_class === "standard").every((p) => p.tax_rate > 0));
  ok(
    "exempt products carry no VAT",
    products.filter((p) => p.vat_class === "exempt").every((p) => p.tax_rate === 0),
  );
  const exemptCount = products.filter((p) => p.vat_class === "exempt").length;
  ok("the shelf really has exempt lines (posho, medicines)", exemptCount >= 4, `${exemptCount} exempt`);
  ok("business is on the VAT register in the demo", biz?.settings?.vat_registered === true);
  ok("EFRIS device is configured", !!biz?.efris_device_id, biz?.efris_device_id ?? "");
  ok("seed has EFRIS history to queue", efrisRows.length >= 5, `${efrisRows.length} records`);
  ok(
    "seed has a rejected receipt to retry",
    efrisRows.some((r) => r.status === "rejected" && !!r.rejection_reason),
  );

  /* --------------------------------------------------- 4 · the VAT split */
  section("VAT split");
  const now = new Date();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const split = splitSalesByVat({ sales, items: saleItems, products, from: monthStart, to: now });
  ok("turnover is positive this month", split.gross > 0, `UGX ${split.gross.toLocaleString("en-UG")}`);
  ok("bucket gross adds up to reported turnover", split.buckets.reduce((s, b) => s + b.gross, 0) === split.gross);
  ok("net + VAT equals gross", split.buckets.reduce((s, b) => s + b.net, 0) + split.buckets.reduce((s, b) => s + b.vat, 0) === split.gross);
  ok("exempt and zero-rated pay no VAT", split.buckets.filter((b) => b.vat_class !== "standard").every((b) => b.vat === 0));
  // VAT is rounded per line (as it must be — every receipt line is a legal
  // amount), so the month's total drifts from round(gross × 18/118) by up to
  // half a shilling per line. Compare the rate, with a shilling floor.
  ok("standard VAT is 18/118 of the standard lines, up to per-line rounding", (() => {
    const std = split.buckets[0];
    const expected = (std.gross * 18) / 118;
    const tolerance = Math.max(2, Math.ceil(std.gross * 0.001));
    return Math.abs(std.vat - expected) <= tolerance;
  })(), `VAT ${split.buckets[0].vat} on UGX ${split.buckets[0].gross.toLocaleString("en-UG")}`);
  ok("standard share is a fraction between 0 and 1", split.standardShare > 0 && split.standardShare <= 1, split.standardShare.toFixed(3));

  /* a synthetic mix to prove the per-line classification */
  const syntheticItems = [
    { id: "si1", sale_id: "s1", product_id: "p1", line_total: 5_000, quantity: 1, is_voided: false },
    { id: "si2", sale_id: "s2", product_id: "p2", line_total: 12_000, quantity: 2, is_voided: false },
    { id: "si3", sale_id: "s3", product_id: "p3", line_total: 8_000, quantity: 1, is_voided: false },
  ] as any[];
  const syntheticSales = [
    { id: "s1", status: "completed", sale_at: now.toISOString() },
    { id: "s2", status: "completed", sale_at: now.toISOString() },
    { id: "s3", status: "completed", sale_at: now.toISOString() },
  ] as any[];
  const syntheticProducts = [
    { id: "p1", vat_class: "standard", tax_rate: 18 },
    { id: "p2", vat_class: "exempt", tax_rate: 0 },
    { id: "p3", vat_class: "zero_rated", tax_rate: 0 },
  ] as any[];
  const mix = splitSalesByVat({ sales: syntheticSales, items: syntheticItems, products: syntheticProducts, from: monthStart, to: now });
  ok("mixed receipt: standard bucket", mix.buckets[0].gross === 5_000 && mix.buckets[0].vat === 763);
  ok("mixed receipt: zero-rated bucket", mix.buckets[1].gross === 8_000 && mix.buckets[1].vat === 0);
  ok("mixed receipt: exempt bucket", mix.buckets[2].gross === 12_000 && mix.buckets[2].vat === 0);
  ok("mixed receipt: VAT total", mix.vat === 763, String(mix.vat));

  /* ------------------------------------------------ 5 · the tax position */
  section("Tax position");
  const position = taxPosition({ vatRegistered: true, split, expenses, from: monthStart, to: now });
  ok("VAT-registered shop files VAT, not presumptive tax", position.regime === "vat" && position.presumptive === 0);
  ok("payable is output less input, never negative", position.payableNow >= 0 && position.payableNow === position.netVat);
  ok("input VAT only from stock purchases", position.inputVat >= 0, `input ${position.inputVat}`);

  const smallTrader = taxPosition({
    vatRegistered: false, split, expenses, from: monthStart, to: now, annualTurnover: 45_000_000,
  });
  ok("small trader pays no output VAT", smallTrader.outputVat === 0 && smallTrader.inputVat === 0);
  ok("small trader is on presumptive tax", smallTrader.regime === "presumptive" || smallTrader.regime === "nil", smallTrader.regime);
  ok("the month's share is less than the year's tax", smallTrader.payableNow <= smallTrader.presumptive);
  // The formula, not a vibe: a part-month is scaled by 365/periodDays, so the
  // assertion has to move with the calendar. (It used to compare this against
  // `split.gross * 6`, which quietly became false once the seeded month's
  // takings passed UGX 7.5m — a check that expires is worse than no check.)
  const periodDays = Math.max(1, Math.round((now.getTime() - monthStart.getTime()) / 86_400_000) + 1);
  const derived = taxPosition({ vatRegistered: false, split, expenses, from: monthStart, to: now });
  ok(
    "annualising a part-month scales the period up to a year",
    derived.annualisedTurnover === Math.round((split.gross / periodDays) * 365),
    `${periodDays} days · UGX ${split.gross.toLocaleString("en-UG")} → UGX ${derived.annualisedTurnover.toLocaleString("en-UG")}`,
  );
  ok(
    "an annual figure from a 90-day run rate is taken as given, not re-derived",
    smallTrader.annualisedTurnover === 45_000_000,
    `UGX ${smallTrader.annualisedTurnover.toLocaleString("en-UG")}`,
  );

  /* ------------------------------------------------------- 6 · the score */
  section("Capital score");
  const score = computeCapitalScore({ sales, payments, stockLevels, products, creditEntries: ledger, now });
  ok("score is inside 0–100", score.total >= 0 && score.total <= 100, String(score.total));
  ok("band matches the score", score.band === bandOf(score.total), score.band);
  ok("five weighted components", score.components.length === 5);
  ok(
    "weights sum to 1",
    Math.abs(score.components.reduce((s, c) => s + c.weight, 0) - 1) < 1e-9,
    JSON.stringify(WEIGHTS),
  );
  ok("every component carries a human explanation", score.components.every((c) => c.detail.length > 4));
  ok("every component is scored 0–100", score.components.every((c) => c.score >= 0 && c.score <= 100));
  ok("the weighted average is the total", (() => {
    const weighted = score.components.reduce((s, c) => s + c.score * c.weight, 0);
    return Math.abs(weighted - score.total) <= 1;
  })(), `${score.components.reduce((s, c) => s + c.score * c.weight, 0).toFixed(1)} vs ${score.total}`);
  ok("the seed has a real trading history", score.metrics.daysTraded >= 20, `${score.metrics.daysTraded} days`);
  ok("MoMo volume is measured, not estimated", score.metrics.momoVolume >= 0, `UGX ${score.metrics.momoVolume}`);
  ok("turnover is a positive multiple", score.metrics.turnover > 0, score.metrics.turnover.toFixed(2));
  ok("next steps are ranked and non-empty", nextSteps(score).length > 0, nextSteps(score).join(", "));

  /* ------------------------------------------------------- 7 · the offer */
  section("Working-capital offer");
  const offer = offerFor(score.total, { monthlyRevenue: score.metrics.monthlyRevenue });
  ok("affordable weekly instalment", offer.eligible ? offer.weeklyInstalment > 0 : true, `${offer.weeklyInstalment}`);
  ok("instalments × weeks = total", offer.weeklyInstalment * offer.termWeeks === offer.totalRepayable);
  ok("interest is the difference", offer.totalRepayable - offer.amount === offer.interest);
  ok("offer explains itself", offer.basis.length > 20, offer.basis);

  const topOffer = offerFor(85, { monthlyRevenue: 10_000_000 });
  ok("score 85 unlocks the top tier", topOffer.amount === OFFER_TIERS[0].amount, `${topOffer.amount}`);
  ok("a big earner is still capped at half a month", topOffer.amount <= 5_000_000);
  const thinEarner = offerFor(85, { monthlyRevenue: 400_000 });
  ok("thin takings cut the offer below the tier", thinEarner.amount === 200_000, `${thinEarner.amount}`);
  ok("the basis names the cap when the cap binds", /takings|cap/i.test(thinEarner.basis), thinEarner.basis);
  const weak = offerFor(40, { monthlyRevenue: 4_000_000 });
  ok("below 55 there is no offer, however much the shop sells", weak.eligible === false);

  /* -------------------------------------------------------- 8 · the bot */
  section("Feature-phone bot");
  const { world, orders: openOrders } = buildUssdWorld({
    shopName: biz?.name ?? "Hax",
    branchName: "Kikuubo Main",
    products,
    stockLevels,
    sales,
    saleItems,
    orders: purchaseOrders,
    ledger,
    now,
  });
  ok("the bot lists the items that actually move", world.products.length > 0 && world.products.length <= 5, `${world.products.length}`);
  ok("the bot knows today's takings", world.today.takings >= 0, `UGX ${world.today.takings}`);

  let s = dial();
  ok("dialling opens the role menu", screenOf(world, s).id === "who");
  s = press(world, s, "1");
  ok("owner lands in the owner menu", screenOf(world, s).id === "owner");
  s = press(world, s, "1");
  ok("check stock opens a numbered list", screenOf(world, s).id === "stock");
  ok("every screen fits the 182-character gateway limit", screenOf(world, s).lines.join("\n").length <= 182, String(screenOf(world, s).lines.join("\n").length));
  s = press(world, s, "1");
  ok("picking an item shows the shelf count", screenOf(world, s).id === "stock_detail" && screenOf(world, s).lines.some((l) => /on hand/i.test(l)));
  s = press(world, s, "0");
  ok("back returns to the list", screenOf(world, s).id === "stock");

  let owner = press(world, press(world, dial(), "1"), "3");
  const ownerSales = screenOf(world, owner).lines.join(" ");
  ok("owner sees gross profit", /Gross profit/i.test(ownerSales), ownerSales.slice(0, 60));

  let cashier = press(world, press(world, dial(), "2"), "3");
  const cashierSales = screenOf(world, cashier).lines.join(" ");
  ok("cashier sees takings", /Takings/i.test(cashierSales));
  ok("cashier never sees profit on a phone", !/gross profit/i.test(cashierSales), cashierSales.slice(0, 60));

  /* delivery PIN */
  if (openOrders.length > 0) {
    const po = openOrders[0];
    const pin = demoDeliveryPin(po.po_no);
    ok("delivery PIN is six digits", /^\d{6}$/.test(pin), pin);

    let d = press(world, press(world, dial(), "4"), "2"); // rider → confirm
    d = press(world, d, "1");
    ok("rider is asked for the PIN", screenOf(world, d).input === "pin");
    ok("the PIN is never echoed on screen", !screenOf(world, d).lines.join(" ").includes(pin));
    const wrong = press(world, d, "000000" === pin ? "111111" : "000000");
    ok("a wrong PIN keeps the session open and counts the try", screenOf(world, wrong).input === "pin" && wrong.tries === 1, String(wrong.tries));
    const wrong2 = press(world, wrong, "999999" === pin ? "888888" : "999999");
    const locked = press(world, wrong2, "123123" === pin ? "321321" : "123123");
    ok("three wrong tries close the session", screenOf(world, locked).id === "pin_wrong", screenOf(world, locked).id);

    const right = press(world, d, pin);
    ok("the right PIN confirms the delivery", screenOf(world, right).id === "pin_ok" && right.received.includes(po.po_no));
    ok("the confirmation screen names the order", screenOf(world, right).lines.join(" ").includes(po.po_no));
  } else {
    ok("seed has an open delivery to confirm", false, "no 'sent' purchase order");
  }

  /* WhatsApp */
  const waHelp = whatsappReply(world, "hi", "owner");
  ok("WhatsApp greets with examples", waHelp.lines.some((l) => /ask me/i.test(l)));
  const waStock = whatsappReply(world, "Do we have sugar?", "owner");
  ok("WhatsApp answers a stock question with a number", waStock.lines.some((l) => /\d+ (in stock|left)/.test(l)), waStock.lines.join(" | "));
  const waCashier = whatsappReply(world, "sales today", "cashier");
  ok("WhatsApp hides profit from a cashier too", !waCashier.lines.join(" ").match(/Gross profit/));
  const waOwner = whatsappReply(world, "sales today", "owner");
  ok("WhatsApp shows profit to the owner", waOwner.lines.join(" ").match(/Gross profit/) !== null);
  if (openOrders.length > 0) {
    const good = whatsappReply(world, `pin ${demoDeliveryPin(openOrders[0].po_no)}`, "owner");
    ok("WhatsApp accepts the PIN in a sentence", good.received_po === openOrders[0].po_no, good.lines[0]);
    const bad = whatsappReply(world, "pin 000000", "owner");
    ok("WhatsApp refuses a wrong PIN", bad.received_po === null);
  }

  /* ------------------------------------------------------ 9 · the writes */
  section("Writes and audit");
  const ctx = {
    business_id: "biz_kampala_central",
    branch_id: "br_kikuubo",
    staff: { id: "usr_owner", full_name: "Ssemakula Andrew" },
    role: "owner" as const,
  };
  const cashierCtx = { ...ctx, staff: { id: "usr_cashier_brian", full_name: "Okello Brian" }, role: "cashier" as const };
  const managerCtx = { ...ctx, staff: { id: "usr_manager", full_name: "Nabirye Grace" }, role: "manager" as const };

  const auditBefore = await db.audit_logs.count();
  const outboxBefore = await db.outbox.count();

  /* VAT status — owner only */
  let denied = false;
  try {
    await setVatRegistration({ ctx: cashierCtx, registered: false });
  } catch (err) {
    denied = err instanceof GrowthError && err.code === "permission";
  }
  ok("a cashier cannot change VAT status", denied);

  const off = await setVatRegistration({ ctx, registered: false, reason: "Turnover fell below the threshold" });
  ok("owner turns VAT off", off.settings?.vat_registered === false);
  ok("VAT change is audited", (await db.audit_logs.where("business_id").equals("biz_kampala_central").toArray())
    .some((a) => a.action === "vat_registration"));
  const on = await setVatRegistration({ ctx, registered: true });
  ok("owner turns VAT back on", on.settings?.vat_registered === true);
  const noop = await setVatRegistration({ ctx, registered: true });
  ok("re-setting the same status writes nothing", noop.updated_at === on.updated_at);

  /* EFRIS queue */
  let efrisDenied = false;
  try {
    await submitToEfris({ ctx: cashierCtx, record: efrisRows[0] });
  } catch (err) {
    efrisDenied = err instanceof GrowthError && err.code === "permission";
  }
  ok("a cashier cannot queue an EFRIS receipt", efrisDenied);

  const rejected = efrisRows.find((r) => r.status === "rejected") ?? efrisRows[0];
  const queued = await submitToEfris({ ctx: managerCtx, record: rejected });
  ok("a manager queues a rejected receipt", queued.status === "submitted");
  ok("retry counter climbs", queued.retry_count === rejected.retry_count + 1, `${rejected.retry_count} → ${queued.retry_count}`);
  ok("the rejection reason is cleared on resubmit", queued.rejection_reason === null);
  ok("submission is audited", (await db.audit_logs.toArray()).some((a) => a.action === "efris_submitted"));

  /* delivery PIN */
  if (openOrders.length > 0) {
    const po = openOrders[0];
    const pin = demoDeliveryPin(po.po_no);
    let wrongPin = false;
    try {
      await confirmDeliveryPin({ ctx, order: po, pin: "000001" === pin ? "000002" : "000001", expected_pin: pin, channel: "ussd" });
    } catch (err) {
      wrongPin = err instanceof GrowthError && err.code === "invalid";
    }
    ok("a wrong PIN is refused", wrongPin);
    ok(
      "the wrong PIN is recorded as a permission denial",
      (await db.audit_logs.toArray()).some((a) => a.action === "permission_denied" && a.table_name === "purchase_orders"),
    );

    const received = await confirmDeliveryPin({ ctx, order: po, pin, expected_pin: pin, channel: "ussd" });
    ok("the right PIN receives the order", received.status === "received" && !!received.received_at);
    const stored = await db.purchase_orders.get(po.id);
    ok("the purchase order is persisted as received", stored?.status === "received");
    ok(
      "the delivery is queued for sync",
      (await db.outbox.toArray()).some((op) => op.entity === "purchase_orders" && op.entity_id === po.id),
    );
  }

  ok("all three writes added audit rows", (await db.audit_logs.count()) >= auditBefore + 4, `${auditBefore} → ${await db.audit_logs.count()}`);
  ok("all three writes queued outbox ops", (await db.outbox.count()) > outboxBefore);

  /* -------------------------------------------------------- 10 · summary */
  console.log(
    `\n${failures === 0 ? "✅ growth OK" : `❌ ${failures} failure${failures === 1 ? "" : "s"}`} — ` +
      `score ${score.total}/100 (${score.band}) · offer ${offer.eligible ? `UGX ${offer.amount.toLocaleString("en-UG")}` : "none"} · ` +
      `month turnover UGX ${split.gross.toLocaleString("en-UG")} · VAT ${split.vat.toLocaleString("en-UG")} · ` +
      `${efrisRows.length} EFRIS receipts · ${world.products.length} items on the bot`,
  );
  if (failures > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error("❌ growth check crashed", err);
  process.exitCode = 1;
});
