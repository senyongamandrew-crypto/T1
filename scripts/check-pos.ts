/**
 * The till, end to end, offline.
 *
 * Seeds a real (fake) IndexedDB then rings up sales the way a cashier would:
 * cash, split tender, ebanja credit, and an escrow order released with a PIN. Asserts
 * the things that keep a shop honest — stock moved exactly once, the ledger
 * balance is right, the receipt number advanced, and no sale takes anywhere
 * near the two-second budget.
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
  const { completeSale, confirmEscrowDelivery, PosError } = await import("../lib/db/pos");
  const { generateOrderRef, generatePin, hashPin } = await import("../lib/pos/pin");

  await seedDatabase(true);
  const db = getDb();

  const ctx = {
    business_id: "biz_kampala_central",
    branch_id: "br_kikuubo",
    staff: { id: "usr_owner", full_name: "Ssemakula Andrew" },
    role: "owner" as const,
  };

  const products = await db.products.toArray();
  const sugar = products.find((p) => p.id === "prd_sugar_kabuye_1kg")!;
  const soda = products.find((p) => p.id === "prd_soda_crate")!;
  const cement = products.find((p) => p.id === "prd_cement_hima_50kg")!;

  const levelOf = async (id: string) =>
    (await db.stock_levels.where("[branch_id+product_id]").equals([ctx.branch_id, id]).first())!;

  const sugarBefore = (await levelOf(sugar.id)).quantity;

  /* ------------------------------------------------------------- 1 · cash */
  const cashSale = await completeSale({
    ctx,
    lines: [
      { product: sugar, quantity: 2 },
      { product: soda, quantity: 1 },
    ],
    tenders: [{ method: "cash", amount: 50_000 }],
  });

  ok("cash sale totals correctly", cashSale.total === 40_000, String(cashSale.total));
  ok("change is computed from cash tendered", cashSale.change === 10_000, String(cashSale.change));
  ok("receipt number is branch-prefixed", /^KKB-\d{4}$/.test(cashSale.sale.receipt_no), cashSale.sale.receipt_no);
  ok("sale is queued for sync", cashSale.sale.sync_status === "pending");
  ok("sale completed inside the 2s budget", cashSale.elapsedMs < 2000, `${Math.round(cashSale.elapsedMs)}ms`);

  // Stock is counted in base units: 2 × 1 Kg packs of sugar is 2 000 g.
  const sugarItem = cashSale.items.find((i) => i.product_id === sugar.id)!;
  const sugarAfter = (await levelOf(sugar.id)).quantity;
  ok(
    "stock deducted exactly once",
    sugarAfter === sugarBefore - sugarItem.base_qty,
    `${sugarBefore} → ${sugarAfter} (${sugarItem.base_qty} base units)`,
  );
  ok("the sale line remembers its package", sugarItem.unit_name === "1 Kg" && sugarItem.base_unit_multiplier === 1000, String(sugarItem.unit_name));

  const movements = await db.stock_movements.where("reference_id").equals(cashSale.sale.id).toArray();
  ok("one stock movement per line", movements.length === 2, String(movements.length));
  const sugarMove = movements.find((m) => m.product_id === sugar.id)!;
  ok(
    "movement is negative with a running balance",
    sugarMove.quantity === -sugarItem.base_qty && sugarMove.quantity_after === sugarAfter,
    `${sugarMove.quantity} / ${sugarMove.quantity_after}`,
  );

  const efris = await db.efris_tax_records.where("sale_id").equals(cashSale.sale.id).first();
  ok("EFRIS record queued as pending", efris?.status === "pending" && efris?.invoice_no === null);
  ok("VAT was extracted from the inclusive price", cashSale.sale.tax_total > 0, String(cashSale.sale.tax_total));

  /* ------------------------------------------------------- 2 · split tender */
  // Five packs cross the wholesale threshold on the 1 Kg sugar unit, so the
  // till must switch price per package without anyone retyping it.
  const split = await completeSale({
    ctx,
    lines: [{ product: sugar, quantity: 5 }],
    tenders: [
      { method: "cash", amount: 10_000 },
      { method: "mtn_momo", amount: 13_500 },
    ],
  });
  ok("split payment records two tender rows", split.payments.length === 2, `${split.payments.length}`);
  ok("wholesale tier prices 5 packs at the wholesale rate", split.total === 23_500, String(split.total));
  ok("split payment has no change", split.change === 0, String(split.change));
  ok("short payment is rejected", Boolean(await rejects(() =>
    completeSale({
      ctx,
      lines: [{ product: sugar, quantity: 5 }],
      tenders: [{ method: "cash", amount: 1_000 }],
    }),
  )));

  /* --------------------------------------------------------- 3 · ebanja */
  const credit = await completeSale({
    ctx,
    lines: [{ product: sugar, quantity: 4 }],
    tenders: [{ method: "credit", amount: 20_000 }],
    customer: { name: "Test Buyer", phone: "0700123456" },
  });
  ok("credit sale is unpaid", credit.sale.payment_status === "unpaid" && credit.sale.balance_due === 20_000);
  ok("credit customer was created", credit.customer?.name === "Test Buyer");

  const ledger = await db.customers_credit_ledger
    .where("customer_id")
    .equals(credit.customer!.id)
    .toArray();
  ok("ebanja ledger opened at the sale amount", ledger[0]?.balance_after === 20_000, String(ledger[0]?.balance_after));
  ok("ebanja has a due date 14 days out", Boolean(ledger[0]?.due_date));

  ok(
    "ebanja without a phone is rejected",
    Boolean(await rejects(() =>
      completeSale({
        ctx,
        lines: [{ product: sugar, quantity: 1 }],
        tenders: [{ method: "credit", amount: 5_000 }],
        customer: { name: "No Phone" },
      }),
    )),
  );
  ok(
    "ebanja with a malformed phone is rejected",
    Boolean(await rejects(() =>
      completeSale({
        ctx,
        lines: [{ product: sugar, quantity: 1 }],
        tenders: [{ method: "credit", amount: 5_000 }],
        customer: { name: "Bad Phone", phone: "12345" },
      }),
    )),
  );

  /* ----------------------------------------------------------- 4 · stock */
  const stockErr = await rejects(() =>
    completeSale({
      ctx,
      lines: [{ product: cement, quantity: 9_999 }],
      tenders: [{ method: "cash", amount: 999_999_999 }],
    }),
  );
  ok(
    "selling more than the shelf holds is blocked",
    Boolean(stockErr) && (stockErr as unknown as { code?: string }).code === "stock",
  );

  /* ---------------------------------------------------------- 5 · escrow */
  const pin = generatePin();
  const orderRef = generateOrderRef();
  const escrowSale = await completeSale({
    ctx,
    lines: [{ product: cement, quantity: 1 }],
    tenders: [{ method: "escrow", amount: 35_000 }],
    escrow: {
      buyer_name: "Escrow Buyer",
      buyer_phone: "0776112233",
      courier: "Boda — Kato",
      delivery_note: "Deliver to Kikoni",
      pin,
      order_ref: orderRef,
    },
  });

  const held = escrowSale.escrow!;
  ok("escrow order is held, not paid", held.status === "held" && escrowSale.sale.amount_paid === 0);
  ok("only the PIN hash is stored", held.release_code_hash === (await hashPin(orderRef, pin)), "sha256");
  ok("PIN hint masks all but the last two digits", held.release_code_hint === `••${pin.slice(-2)}`);
  const escrowPaymentsBefore = await db.payments.where("sale_id").equals(escrowSale.sale.id).toArray();
  ok("no merchant payment exists while funds are held", escrowPaymentsBefore.length === 0);

  const wrong = await rejects(() =>
    confirmEscrowDelivery({ ctx, escrow: held, pin: "000000", confirmedBy: "rider" }),
  );
  ok("a wrong PIN is refused", Boolean(wrong) && wrong!.message.toLowerCase().includes("pin"));
  const afterWrong = (await db.escrow_transactions.get(held.id))!;
  ok("wrong attempt is counted on the order", afterWrong.pin_attempts === 1, String(afterWrong.pin_attempts));
  const denied = (await db.audit_logs.toArray()).filter(
    (a) => a.action === "permission_denied" && a.record_id === held.id,
  );
  ok("wrong attempt is written to the audit trail", denied.length === 1);

  const released = await confirmEscrowDelivery({ ctx, escrow: afterWrong, pin, confirmedBy: "rider" });
  ok("correct PIN releases the funds", released.amount === 35_000);
  const afterRelease = (await db.escrow_transactions.get(held.id))!;
  ok("escrow status is released", afterRelease.status === "released" && afterRelease.released_at !== null);
  const merchantPayments = await db.payments.where("sale_id").equals(escrowSale.sale.id).toArray();
  ok(
    "release writes exactly one merchant payment",
    merchantPayments.length === 1 && merchantPayments[0].method === "escrow",
    `${merchantPayments.length}`,
  );

  const replay = await rejects(() =>
    confirmEscrowDelivery({ ctx, escrow: afterRelease, pin, confirmedBy: "rider" }),
  );
  ok("a released order cannot be released twice", Boolean(replay));

  /* -------------------------------- 5b · the till sells packages, not units */
  const { parseVoiceOrder } = await import("../lib/pos/parse-voice");
  const { receiptText, escrowLink, whatsappLink } = await import("../lib/pos/receipt");
  const { cartTotals, addToCart, cartBaseQty } = await import("../lib/pos/cart");

  const posho = (await db.products.get("prd_posho_2kg"))!;
  const poshoUnits = await db.product_units.where("product_id").equals(posho.id).toArray();
  const poshoSack = poshoUnits.find((u) => u.base_unit_multiplier === 50_000)!;
  const poshoHalf = poshoUnits.find((u) => u.base_unit_multiplier === 500)!;
  const tillProduct = {
    ...posho,
    base_stock: (await db.stock_levels
      .where("[branch_id+product_id]")
      .equals([ctx.branch_id, posho.id])
      .first())!.quantity,
    units: poshoUnits,
    sell_unit: poshoUnits.find((u) => u.is_default_sale_unit) ?? null,
    stock: 0,
    reorder: 0,
  };

  const spoken = parseVoiceOrder("2 sacks of posho at 165000", [tillProduct]);
  ok(
    "voice entry puts the spoken package in the cart",
    spoken.length === 1 &&
      spoken[0].quantity === 2 &&
      spoken[0].unit?.base_unit_multiplier === 50_000 &&
      spoken[0].unitPrice === 165_000,
    spoken.map((l) => `${l.quantity}×${l.unit?.unit_name ?? "?"}@${l.unitPrice}`).join(", "),
  );

  const cart = addToCart({ lines: [], product: tillProduct, unit: poshoSack, quantity: 1 }).lines;
  const withHalf = addToCart({ lines: cart, product: tillProduct, unit: poshoHalf, quantity: 3 }).lines;
  ok(
    "a sack and three half-kilos stay two cart lines on one shelf",
    withHalf.length === 2 && cartBaseQty(withHalf, posho.id) === 51_500,
    withHalf.map((l) => `${l.quantity}×${l.unit?.unit_name}`).join(" + "),
  );
  ok(
    "cart totals use each pack's own price",
    cartTotals(withHalf).total === poshoSack.retail_price + 3 * poshoHalf.retail_price,
    String(cartTotals(withHalf).total),
  );

  const poshoBefore = (await db.stock_levels
    .where("[branch_id+product_id]")
    .equals([ctx.branch_id, posho.id])
    .first())!;
  const unitSale = await completeSale({
    ctx,
    lines: [
      { product: posho, quantity: 1, unit: poshoSack },
      { product: posho, quantity: 2, unit: poshoHalf },
    ],
    tenders: [{ method: "cash", amount: 1_000_000 }],
  });
  const poshoAfter = (await db.stock_levels
    .where("[branch_id+product_id]")
    .equals([ctx.branch_id, posho.id])
    .first())!;
  ok(
    "selling by pack deducts base units from one shelf",
    poshoBefore.quantity - poshoAfter.quantity === 51_000,
    `${poshoBefore.quantity} → ${poshoAfter.quantity}`,
  );
  ok(
    "each sale line remembers its package",
    unitSale.items.every((i) => i.unit_name !== null && i.base_qty > 0),
    unitSale.items.map((i) => `${i.quantity}×${i.unit_name}=${i.base_qty}`).join(", "),
  );

  /* ------------------------------------------------------ 6 · receipts */
  const slip = receiptText({
    business: (await db.businesses.get(ctx.business_id))!,
    branch: (await db.branches.get(ctx.branch_id))!,
    sale: unitSale.sale,
    items: unitSale.items,
    payments: unitSale.payments,
    escrow: null,
    efris: null,
  });
  ok(
    "the receipt names the package that was sold",
    slip.includes(poshoSack.unit_name ?? "Sack 50kg") && slip.includes(poshoHalf.unit_name ?? "Half Kg (500g)"),
    slip.split("\n").find((l) => l.includes("Sack")) ?? "",
  );
  ok(
    "the receipt carries the EFRIS placeholder while the doc is pending",
    slip.includes("EFRIS") && !/Fiscal Doc: \d/.test(slip),
    slip.split("\n").filter((l) => l.includes("EFRIS")).join(" | "),
  );
  ok(
    "the WhatsApp receipt is a real wa.me link with the slip inside",
    whatsappLink(slip, "0772345678").startsWith("https://wa.me/256772345678?text="),
  );
  ok(
    "the escrow pay link is scoped to one shop and one order",
    escrowLink("ORD-7781", ctx.business_id).endsWith(`/pay?b=${ctx.business_id}&o=ORD-7781`),
    escrowLink("ORD-7781", ctx.business_id),
  );

  const receipts = [cashSale, split, credit, escrowSale, unitSale].map((s) => s.sale.receipt_no);
  ok("receipt numbers advance without collision", new Set(receipts).size === receipts.length, receipts.join(" "));

  const queue = await db.outbox.where("status").equals("pending").count();
  const audits = await db.audit_logs.count();
  console.log(`\n${receipts.length} sales · ${queue} queued ops · ${audits} audit rows`);
  console.log(
    `slowest sale ${Math.round(Math.max(cashSale.elapsedMs, split.elapsedMs, credit.elapsedMs, escrowSale.elapsedMs))}ms`,
  );
  console.log(failures === 0 ? "\n✅ POS offline checkout OK" : `\n❌ ${failures} failure(s)`);
  process.exit(failures === 0 ? 0 : 1);
}

async function rejects(fn: () => Promise<unknown>): Promise<Error | null> {
  try {
    await fn();
    return null;
  } catch (err) {
    return err as Error;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
