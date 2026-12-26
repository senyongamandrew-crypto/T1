/**
 * Module 3 — ledgers, end to end.
 *
 * The parser is the risky part: a wrong amount or a swapped name sends a
 * customer's money to the wrong place, and the shop only finds out at cash-up.
 * So the formats are pinned first, then the matching rules, then the writes.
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

async function main() {
  const { seedDatabase } = await import("../lib/db/seed");
  const { getDb } = await import("../lib/db");
  const {
    parseMomoSms, extractSender, extractTimestamp, normalisePhone, needsReview, isDuplicate,
  } = await import("../lib/ledgers/parse-momo");
  const { matchMomo, namesMatch } = await import("../lib/ledgers/match-momo");
  const { buildDebtors, summariseDebtors, reliabilityOf } = await import("../lib/ledgers/debtors");
  const { buildReminderMessage, smsSegments } = await import("../lib/ledgers/reminder");
  const { loadDictionary } = await import("../lib/i18n/dictionaries");
  const { creditState } = await import("../lib/analytics");
  const {
    saveMomoMessage, applyMomoMatch, ignoreMomoMessage, logReminderSent, LedgerError,
  } = await import("../lib/db/ledgers");
  const { recordExpense } = await import("../lib/db/mutations");

  /* ------------------------------------------------- 1 · parser: MTN text */
  const mtn = parseMomoSms(
    "Y'ello. You have received UGX 85,000 from NAMUKASA SARAH 256772345678. Ref: MP882134905. Your new balance is UGX 1,254,300. Fee UGX 850.",
  );
  ok("MTN: provider detected", mtn.provider === "mtn");
  ok("MTN: amount read (not the fee or balance)", mtn.amount === 85_000, String(mtn.amount));
  ok("MTN: fee read separately", mtn.fee === 850, String(mtn.fee));
  ok("MTN: balance read", mtn.balance_after === 1_254_300, String(mtn.balance_after));
  ok("MTN: transaction id", mtn.transaction_id === "MP882134905", String(mtn.transaction_id));
  ok("MTN: sender name", mtn.sender_name === "NAMUKASA SARAH", String(mtn.sender_name));
  ok("MTN: sender phone normalised", mtn.sender_phone === "0772345678", String(mtn.sender_phone));
  ok("MTN: high confidence", mtn.confidence >= 0.9, String(mtn.confidence));
  ok("MTN: no review needed", needsReview(mtn) === false);

  /* --------------------------------------- 2 · parser: number before name */
  const mtn2 = parseMomoSms(
    "You have received UGX 45,000 from 256772345678 NAKATO SARAH. Financial Transaction Id: 1234567890. Balance: UGX 1,254,300. Date: 2025-12-06 14:32",
  );
  ok("MTN alt: amount survives the reordered sentence", mtn2.amount === 45_000, String(mtn2.amount));
  ok("MTN alt: name still found when the number comes first", mtn2.sender_name === "NAKATO SARAH", String(mtn2.sender_name));
  ok("MTN alt: financial transaction id", mtn2.transaction_id === "1234567890", String(mtn2.transaction_id));
  ok("MTN alt: timestamp parsed", mtn2.occurred_at?.startsWith("2025-12-06T14:32") === true, String(mtn2.occurred_at));

  /* ------------------------------------------------ 3 · parser: Airtel */
  const airtel = parseMomoSms(
    "Airtel Money: You have received UGX 30,000 from 0759887665 AISHA NABIRYE. TID 7734100221. Balance UGX 486,000.",
  );
  ok("Airtel: provider detected", airtel.provider === "airtel");
  ok("Airtel: amount", airtel.amount === 30_000, String(airtel.amount));
  ok("Airtel: phone first, name second", airtel.sender_phone === "0759887665" && airtel.sender_name === "AISHA NABIRYE", `${airtel.sender_phone} / ${airtel.sender_name}`);
  ok("Airtel: TID", airtel.transaction_id === "7734100221", String(airtel.transaction_id));

  const airtelNoName = parseMomoSms(
    "Airtel Money: UGX 18,500 received from 0703445990. TID 7733990012. Balance UGX 512,000.",
  );
  ok("Airtel: amount when 'received' comes after the figure", airtelNoName.amount === 18_500, String(airtelNoName.amount));
  ok("Airtel: missing name is recorded, not invented", airtelNoName.sender_name === null && airtelNoName.sender_phone === "0703445990");

  /* ----------------------------------------------- 4 · parser: fallbacks */
  const outgoing = parseMomoSms(
    "Y'ello. You have sent UGX 20,000 to KAMYA JOHN 0782111222. Ref: MP990011223. Your new balance is UGX 300,000.",
  );
  ok("direction: outgoing money is not income", outgoing.direction === "out", outgoing.direction);

  const decimal = parseMomoSms("You have received UGX 85,000.00 from TEST USER 0772000111. Ref: MP123456789.");
  ok("amount with decimals rounds to whole shillings", decimal.amount === 85_000, String(decimal.amount));

  const garbage = parseMomoSms("Hey, are we still meeting at 3pm? Bring the receipt book.");
  ok("garbage is rejected, not guessed", garbage.recognised === false && garbage.amount === null);
  ok("garbage carries an explicit issue", garbage.issues.includes("not_a_momo_message"), garbage.issues.join(","));
  ok("garbage needs review", needsReview(garbage) === true);

  ok("phone: 0772… stays", normalisePhone("0772345678") === "0772345678");
  ok("phone: +256… converts", normalisePhone("+256772345678") === "0772345678");
  ok("phone: 772345678 (no zero) converts", normalisePhone("772345678") === "0772345678");

  const sender = extractSender("You have received UGX 1,000 from 0700123456. TID 1234567.");
  ok("sender: phone only when no name is present", sender.phone === "0700123456" && sender.name === null, `${sender.name}`);
  ok(
    "timestamp: day-first date",
    extractTimestamp("06/12/2025 09:15")?.startsWith("2025-12-06T09:15") === true,
    String(extractTimestamp("06/12/2025 09:15")),
  );
  ok(
    "timestamp: month name",
    extractTimestamp("06 Dec 2025 02:15 PM")?.startsWith("2025-12-06T14:15") === true,
    String(extractTimestamp("06 Dec 2025 02:15 PM")),
  );

  /* ----------------------------------------------------- 5 · seed shapes */
  await seedDatabase(true);
  const db = getDb();

  const ctx = {
    business_id: "biz_kampala_central",
    branch_id: "br_kikuubo",
    staff: { id: "usr_owner", full_name: "Ssemakula Andrew" },
    role: "owner" as const,
  };
  const cashierCtx = { ...ctx, staff: { id: "usr_cashier_brian", full_name: "Okello Brian" }, role: "cashier" as const };

  const customers = await db.customers.toArray();
  const ledger = await db.customers_credit_ledger.toArray();
  const states = creditState(ledger);
  const debtors = buildDebtors({ customers, entries: ledger, balances: states });
  const totals = summariseDebtors(debtors);
  ok("seed has ebanja debtors", debtors.length >= 2, `${debtors.length} debtors, UGX ${totals.total}`);
  ok("debtors are sorted by how late they are", debtors.every((d, i) => i === 0 || debtors[i - 1].days_overdue >= d.days_overdue));
  ok("every debtor carries a reliability badge", debtors.every((d) => ["excellent", "good", "watch", "risky"].includes(d.reliability)));

  const nakato = debtors.find((d) => d.customer.name.includes("Nakato")) ?? debtors[0];
  ok("a named debtor is available for the demo", !!nakato, nakato?.customer.name);

  /* ------------------------------------------------------ 6 · reliability */
  ok("reliability: 45 days late is risky", reliabilityOf({ trustScore: 90, daysOverdue: 45, balance: 10_000 }) === "risky");
  ok("reliability: 10 days late is watch", reliabilityOf({ trustScore: 90, daysOverdue: 10, balance: 10_000 }) === "watch");
  ok("reliability: clean balance is excellent", reliabilityOf({ trustScore: 60, daysOverdue: 0, balance: 0 }) === "excellent");

  /* --------------------------------------------------------- 7 · matching */
  const openSales = (await db.sales.where("branch_id").equals("br_kikuubo").toArray())
    .filter((s) => s.status === "completed" && s.balance_due > 0);
  ok("seed has open sales to match against", openSales.length > 0, String(openSales.length));

  const ebanjaMsg = parseMomoSms(
    `Y'ello. You have received UGX ${nakato.balance.toLocaleString("en-US")} from ${nakato.customer.name.toUpperCase()} 256${nakato.customer.phone.replace(/^0/, "")}. Ref: MP555000111. Your new balance is UGX 900,000.`,
  );
  const candidates = matchMomo(ebanjaMsg, {
    openSales,
    customers,
    balances: new Map([...states.entries()].map(([id, s]) => [id, s.balance])),
    staffPhones: ["+256772401882"],
    staffNames: ["Ssemakula Andrew"],
    businessPhones: ["+256414234567"],
    businessName: "Kampala Central General Traders",
  });
  const top = candidates[0];
  ok("matching: the debtor is the top candidate", top?.kind === "kukopa" && top.id === nakato.customer.id, `${top?.kind} ${top?.label} ${top?.score}`);
  ok("matching: phone and exact amount are cited as reasons", top?.reasons.includes("phone_match") === true && top?.reasons.includes("exact_amount") === true, top?.reasons.join(","));

  const personalMsg = parseMomoSms("You have received UGX 120,000 from Ssemakula Andrew 256772401882. Ref: MP771002999.");
  const personal = matchMomo(personalMsg, {
    openSales, customers, balances: new Map(), staffPhones: ["+256772401882"], staffNames: ["Ssemakula Andrew"],
  });
  ok("matching: the owner's own number is flagged personal", personal[0]?.kind === "personal" && personal[0].score >= 90, `${personal[0]?.kind} ${personal[0]?.score}`);

  ok("names match across word order", namesMatch("NAKATO SARAH", "Sarah Nakato"));
  ok("names do not match strangers", namesMatch("KAMYA JOHN", "Nakato Sarah") === false);

  /* ---------------------------------------------------- 8 · save + apply */
  const saved = await saveMomoMessage({ ctx, raw: ebanjaMsgText(ebanjaMsg), parsed: ebanjaMsg });
  ok("message saved with its confidence", saved.status === "parsed" && saved.confidence >= 0.75, saved.status);

  let duplicateBlocked: unknown = null;
  try {
    await saveMomoMessage({ ctx, raw: ebanjaMsgText(ebanjaMsg), parsed: ebanjaMsg });
  } catch (err) {
    duplicateBlocked = err;
  }
  ok("the same transaction id cannot be booked twice", duplicateBlocked instanceof LedgerError, String((duplicateBlocked as any)?.code));

  const balanceBefore = states.get(nakato.customer.id)?.balance ?? 0;
  const applied = await applyMomoMatch({
    ctx, message: saved, match: { kind: "kukopa", id: nakato.customer.id },
  });
  ok("repayment returns the remaining balance", applied.remaining === balanceBefore - nakato.balance, `${balanceBefore} → ${applied.remaining}`);
  /*
   * Read the row this repayment just wrote, by its payment id — not "the last
   * entry by timestamp". The seeded demo day runs to fixed clock times, so early
   * in the morning some seeded rows are stamped after the row written now, and
   * "the last one" is somebody else's entry.
   */
  const afterEntries = await db.customers_credit_ledger.where("customer_id").equals(nakato.customer.id).toArray();
  const newBalance =
    afterEntries.find((row) => row.payment_id === applied.payment?.id)?.balance_after ??
    afterEntries.sort((a, b) => a.occurred_at.localeCompare(b.occurred_at)).at(-1)!.balance_after;
  ok("customer balance drops on the ledger", newBalance === balanceBefore - nakato.balance, String(newBalance));
  ok("a payment row carries the provider transaction id", applied.payment?.provider_tx_id === ebanjaMsg.transaction_id, String(applied.payment?.provider_tx_id));
  ok("the payment is reconciled on arrival", applied.payment?.reconciled === true);
  const matchedMsg = await db.momo_parsed_messages.get(saved.id);
  ok("the message is marked matched and linked", matchedMsg?.status === "matched" && matchedMsg.matched_payment_id === applied.payment?.id);

  let doubleApply: unknown = null;
  try {
    await applyMomoMatch({ ctx, message: matchedMsg!, match: { kind: "kukopa", id: nakato.customer.id } });
  } catch (err) {
    doubleApply = err;
  }
  ok("a matched message cannot be applied twice", doubleApply instanceof LedgerError, String((doubleApply as any)?.code));

  /* ------------------------------------------------------- 9 · to a sale */
  const sale = openSales[0];
  const saleMsg = parseMomoSms(
    `You have received UGX ${sale.balance_due.toLocaleString("en-US")} from CUSTOMER ${sale.customer_name ?? "WALK IN"} 256700111222. Ref: MP998877665.`,
  );
  const savedSale = await saveMomoMessage({ ctx, raw: ebanjaMsgText(saleMsg), parsed: saleMsg });
  const saleApplied = await applyMomoMatch({ ctx, message: savedSale, match: { kind: "sale", id: sale.id } });
  const saleAfter = await db.sales.get(sale.id);
  ok("sale settlement clears the balance", saleAfter?.balance_due === 0, String(saleAfter?.balance_due));
  ok("sale is marked paid", saleAfter?.payment_status === "paid", String(saleAfter?.payment_status));
  ok("sale settlement is reported back", saleApplied.remaining === 0);

  /* --------------------------------------------------- 10 · personal money */
  const personalSaved = await saveMomoMessage({ ctx, raw: personalMsgText(), parsed: personalMsg });
  const beforePayments = await db.payments.count();
  const personalApplied = await applyMomoMatch({ ctx, message: personalSaved, match: { kind: "personal", id: "personal_name" } });
  const afterPayments = await db.payments.count();
  ok("personal money creates no ledger row", personalApplied.payment === null && afterPayments === beforePayments, `${beforePayments} → ${afterPayments}`);
  ok("personal money is marked ignored", (await db.momo_parsed_messages.get(personalSaved.id))?.status === "ignored");
  const personalAudit = (await db.audit_logs.toArray()).find((a) => a.record_id === personalSaved.id);
  ok("personal money is still audited, with a reason", personalAudit?.reason?.toLowerCase().includes("personal") === true, personalAudit?.reason ?? "");

  /* --------------------------------------------------- 11 · cashier block */
  let cashierBlocked: unknown = null;
  try {
    await saveMomoMessage({ ctx: cashierCtx, raw: "You have received UGX 1,000 from A B 0772000111. Ref: MP000111222.", parsed: parseMomoSms("You have received UGX 1,000 from A B 0772000111. Ref: MP000111222.") });
  } catch (err) {
    cashierBlocked = err;
  }
  ok("a cashier cannot reconcile mobile money", cashierBlocked instanceof LedgerError, String((cashierBlocked as any)?.code));

  /* ------------------------------------------------------- 12 · reminders */
  const lgPack = await loadDictionary("lg");
  const en = buildReminderMessage({
    customerName: nakato.customer.name, businessName: "Kampala Central General Traders", branchName: "Kikuubo",
    balance: 45_000, daysOverdue: 12, dueDate: "24 Nov 2025",
    momoPhone: "0772 401 882", momoName: "Ssemakula Andrew", ownerName: "Ssemakula Andrew", lang: "en", tone: "polite",
  });
  const lg = buildReminderMessage({
    customerName: nakato.customer.name, businessName: "Kampala Central General Traders", branchName: "Kikuubo",
    balance: 45_000, daysOverdue: 12, dueDate: "24 Nov 2025",
    momoPhone: "0772 401 882", momoName: "Ssemakula Andrew", ownerName: "Ssemakula Andrew", lang: "lg", tone: "polite",
    pack: lgPack,
  });
  ok("reminder states the exact balance", en.includes("UGX 45,000"));
  ok("reminder gives the MoMo number to pay into", en.includes("0772 401 882"));
  ok("reminder names how late it is", en.includes("12 days"));
  ok("reminder is written in Luganda too", lg.includes("UGX 45,000") && lg !== en && lg.includes("Webale"), lg.split("\n")[0]);
  ok("reminder fits in a small number of SMS parts", smsSegments(en) <= 4, `${smsSegments(en)} × 160 chars (${en.length})`);

  await logReminderSent({ ctx, customer: nakato.customer, channel: "whatsapp", message: en, balance: 45_000 });
  const reminderAudit = (await db.audit_logs.toArray()).find((a) => a.entity_label?.includes("reminder sent"));
  ok("sending a reminder is audited", !!reminderAudit && reminderAudit.reason === en);

  /* -------------------------------------------------------- 13 · expenses */
  const beforeExpenses = await db.expenses.count();
  const expense = await recordExpense({
    ...ctx,
    category: "utilities",
    description: "Yaka tokens — Kikuubo shop",
    amount: 30_000,
    paid_to: "Umeme agent",
    method: "mtn_momo",
  });
  const expenseRow = await db.expenses.get(expense.id);
  ok("expense is recorded with its category", expenseRow?.category === "utilities" && expenseRow.amount === 30_000);
  const expensePayment = (await db.payments.toArray()).find((p) => p.expense_id === expense.id);
  ok("expense deducts from the chosen rail", expensePayment?.method === "mtn_momo" && expensePayment.direction === "out", String(expensePayment?.method));
  ok("expense count moved by exactly one", (await db.expenses.count()) === beforeExpenses + 1);

  /* ----------------------------------------------------- 14 · sync queue */
  const pendingOps = (await db.outbox.toArray()).filter((op) => op.status === "pending");
  const entities = new Set(pendingOps.map((op) => op.entity));
  ok("ledger writes are queued for sync", pendingOps.length > 10, `${pendingOps.length} ops`);
  ok("queue carries momo, ledger, payments and audit", ["momo_parsed_messages", "customers_credit_ledger", "payments", "audit_logs"].every((e) => entities.has(e)), [...entities].join(", "));

  const dupes = await db.momo_parsed_messages.toArray();
  ok("no duplicate transaction ids in the table", new Set(dupes.map((m) => m.transaction_id).filter(Boolean)).size === dupes.filter((m) => m.transaction_id).length);
  ok("duplicate guard helper agrees", isDuplicate(ebanjaMsg, dupes.map((m) => m.transaction_id).filter((x): x is string => !!x)));

  console.log(
    `\n${failures === 0 ? "✅ ledgers OK" : `❌ ${failures} failure${failures === 1 ? "" : "s"}`} — ` +
      `${debtors.length} debtors · UGX ${totals.total.toLocaleString("en-UG")} on the book · ` +
      `${dupes.length} MoMo messages · ${await db.expenses.count()} expenses`,
  );
  if (failures > 0) process.exitCode = 1;
}

function ebanjaMsgText(parsed: { sender_name: string | null; amount: number | null }) {
  return `You have received UGX ${parsed.amount} from ${parsed.sender_name} 256772345678. Ref: MP555000111.`;
}

function personalMsgText() {
  return "You have received UGX 120,000 from Ssemakula Andrew 256772401882. Ref: MP771002999.";
}

main().catch((err) => {
  console.error("❌ ledger check crashed", err);
  process.exitCode = 1;
});
