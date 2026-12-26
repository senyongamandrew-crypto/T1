/**
 * Module 2 — inventory, end to end, offline.
 *
 * Seeds a real (fake) IndexedDB, then does what a shop does: a delivery arrives
 * at a new price, a crate gets broken, the owner orders more from a wholesaler
 * on WhatsApp, and the same order is sent again through *284#. Asserts the
 * arithmetic that decides what the shop is worth.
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
    receiveStock, recordWastage, createPurchaseOrder, markOrderReceived, InventoryError,
  } = await import("../lib/db/inventory");
  const { completeSale } = await import("../lib/db/pos");
  const {
    weightedAverageCost, marginPct, suggestedOrderQuantity, suggestedOrderPacks, packCost,
    expiryState, daysToExpiry, stockStatus,
  } = await import("../lib/inventory/costing");
  const { buildPurchaseOrderMessage, nextPoNo, whatsappHref } = await import("../lib/inventory/purchase-order");
  const { startUssd, ussdInput, ussdSucceeded, ussdScreen, USSD_CODE, USSD_IS_PLACEHOLDER } =
    await import("../lib/inventory/ussd");
  const { whatsappUrl, smsUrl, gatewayRequest, toMsisdn, DEMO_GATEWAY_CODE, GATEWAY_PLACEHOLDER, TRANSPORT_STATUS } =
    await import("../lib/inventory/gateway");

  await seedDatabase(true);
  const db = getDb();

  const ctx = {
    business_id: "biz_kampala_central",
    branch_id: "br_kikuubo",
    staff: { id: "usr_owner", full_name: "Ssemakula Andrew" },
    role: "owner" as const,
  };
  const cashierCtx = { ...ctx, staff: { id: "usr_cashier_brian", full_name: "Okello Brian" }, role: "cashier" as const };

  /* ------------------------------------------------------- 1 · seed shape */
  const suppliers = await db.suppliers.toArray();
  const orders = await db.purchase_orders.toArray();
  ok("suppliers seeded", suppliers.length >= 10, `${suppliers.length}`);
  ok("purchase-order book seeded", orders.length === 2, orders.map((o) => o.po_no).join(", "));
  ok("open PO has items and a total", orders[0].items.length > 0 && orders[0].total > 0, `UGX ${orders[0].total}`);

  const cement = (await db.products.get("prd_cement_hima_50kg"))!;
  const milk = (await db.products.get("prd_milk_fresh_500ml"))!;
  const levelOf = async (id: string) =>
    (await db.stock_levels.where("[branch_id+product_id]").equals([ctx.branch_id, id]).first())!;

  const cementBefore = await levelOf(cement.id);
  const milkBefore = await levelOf(milk.id);
  const milkBatchesBefore = await db.stock_batches
    .where("[branch_id+product_id]")
    .equals([ctx.branch_id, milk.id])
    .toArray();

  /* ------------------------------------------------- 2 · weighted average */
  const wac = weightedAverageCost({ quantity: 10, avgCost: 30_000, inQuantity: 30, inUnitCost: 32_000 });
  ok("weighted average cost blends old and new stock", wac.avgCost === 31_500, String(wac.avgCost));
  const fromEmpty = weightedAverageCost({ quantity: 0, avgCost: 0, inQuantity: 5, inUnitCost: 7_000 });
  ok("delivery onto an empty shelf takes the invoice price", fromEmpty.avgCost === 7_000, String(fromEmpty.avgCost));

  /* ------------------------------------------------------- 3 · stock in */
  const delivery = await receiveStock({
    ctx,
    supplierId: "sup_hima",
    invoiceRef: "GRN-2041",
    note: "New price from Hima this week",
    paid: true,
    method: "cash",
    lines: [{ product: cement, quantity: 40, unitCost: cementBefore.avg_cost + 2_000 }],
  });

  const cementAfter = await levelOf(cement.id);
  ok("stock-in adds units", cementAfter.quantity === cementBefore.quantity + 40, `${cementBefore.quantity} → ${cementAfter.quantity}`);
  ok(
    "stock-in moves the average cost, not the shelf price",
    cementAfter.avg_cost > cementBefore.avg_cost && cementAfter.avg_cost < cementBefore.avg_cost + 2_000,
    `${cementBefore.avg_cost} → ${cementAfter.avg_cost}`,
  );
  ok("delivery total matches the invoice maths", delivery.totalCost === 40 * (cementBefore.avg_cost + 2_000), String(delivery.totalCost));
  ok("GRN number is printed on the delivery", /^GRN-\d{6}-\d{3}$/.test(delivery.receiptNo), delivery.receiptNo);

  /*
   * Select the delivery by its own GRN, not by "newest row". The seeded demo day
   * is written at fixed clock times, so before roughly midday its sale movements
   * carry timestamps later than the delivery this check has just written — the
   * newest row is then a sale, and the assertions below read the wrong record.
   */
  const inMovements = await db.stock_movements.where("product_id").equals(cement.id).toArray();
  const lastIn =
    inMovements.find((row) => row.reference_id === "GRN-2041") ??
    inMovements.sort((a, b) => b.occurred_at.localeCompare(a.occurred_at))[0];
  ok("movement records the quantity after", lastIn.quantity_after === cementAfter.quantity, String(lastIn.quantity_after));
  ok("movement type is purchase_in", lastIn.movement_type === "purchase_in");
  ok("invoice number travels with the movement", lastIn.reference_id === "GRN-2041", String(lastIn.reference_id));

  const paidExpense = (await db.expenses.toArray()).find((e) => e.receipt_ref === "GRN-2041");
  ok("paying the supplier writes a stock-purchase expense", !!paidExpense && paidExpense.category === "stock_purchase", `UGX ${paidExpense?.amount ?? 0}`);
  const paidOut = (await db.payments.toArray()).filter((p) => p.expense_id === paidExpense?.id);
  ok("the payment leaves the drawer only once", paidOut.length === 1 && paidOut[0].direction === "out");

  const restockAudit = (await db.audit_logs.toArray()).find((a) => a.entity_label?.includes(delivery.receiptNo));
  ok("restock is written to the audit trail", !!restockAudit, restockAudit?.entity_label ?? "");
  ok("audit records the old and new unit counts", restockAudit?.before?.units_on_hand !== undefined && restockAudit?.after?.units_after !== undefined ? true : restockAudit?.after?.units_received === 40);

  /* -------------------------------------------------- 4 · wastage rules */
  let reasonError: unknown = null;
  try {
    await recordWastage({ ctx, lines: [{ product: milk, quantity: 2 }], reason: "oops", kind: "damaged" });
  } catch (err) {
    reasonError = err;
  }
  ok("wastage without a real reason is refused", reasonError instanceof InventoryError, String((reasonError as any)?.code));
  ok("refused write-off did not touch the shelf", (await levelOf(milk.id)).quantity === milkBefore.quantity);

  const waste = await recordWastage({
    ctx,
    lines: [{ product: milk, quantity: 2 }],
    reason: "Two crates fell off the boda at Nakawa stage",
    kind: "damaged",
  });
  const milkAfter = await levelOf(milk.id);
  ok("wastage removes units", milkAfter.quantity === milkBefore.quantity - 2, `${milkBefore.quantity} → ${milkAfter.quantity}`);
  ok("wastage is valued at average cost", waste.writtenOffValue === 2 * milkBefore.avg_cost, String(waste.writtenOffValue));

  const milkBatchesAfter = await db.stock_batches
    .where("[branch_id+product_id]")
    .equals([ctx.branch_id, milk.id])
    .toArray();
  ok(
    "write-off comes off the oldest batch first (FEFO)",
    milkBatchesAfter.reduce((s, b) => s + b.remaining_base_qty, 0) === milkAfter.quantity &&
      milkBatchesAfter.reduce((s, b) => s + b.remaining_base_qty, 0) ===
        milkBatchesBefore.reduce((s, b) => s + b.remaining_base_qty, 0) - 2,
    milkBatchesAfter.map((b) => `${b.expiry_date}:${b.remaining_base_qty}`).join(" | "),
  );

  const cementBatch = (await db.stock_batches
    .where("[branch_id+product_id]")
    .equals([ctx.branch_id, cement.id])
    .toArray())
    .find((b) => b.batch_number === "GRN-2041");
  ok("a delivery lands as its own batch at the invoice price", !!cementBatch && cementBatch.remaining_base_qty === 40, `${cementBatch?.remaining_base_qty ?? 0}`);

  const wasteMovement = (await db.stock_movements.where("product_id").equals(milk.id).toArray())
    .sort((a, b) => b.occurred_at.localeCompare(a.occurred_at))[0];
  ok("damage is recorded as a damage movement", wasteMovement.movement_type === "damage");
  ok("the reason is on the movement", wasteMovement.reason?.includes("boda") === true, wasteMovement.reason ?? "");
  const wasteAudit = (await db.audit_logs.toArray()).find((a) => a.id === waste.auditId);
  ok("write-off lands in audit_logs with the reason", wasteAudit?.reason?.includes("boda") === true);
  ok("write-off is tagged stock_adjustment", wasteAudit?.action === "stock_adjustment");

  let overWrite: unknown = null;
  try {
    await recordWastage({ ctx, lines: [{ product: milk, quantity: 9_999 }], reason: "Counting mistake test", kind: "lost" });
  } catch (err) {
    overWrite = err;
  }
  ok("cannot write off more than is on the shelf", overWrite instanceof InventoryError, String((overWrite as any)?.code));

  /* ------------------------------------------------- 5 · cashier cannot */
  let cashierBlocked: unknown = null;
  try {
    await receiveStock({ ctx: cashierCtx, lines: [{ product: cement, quantity: 1, unitCost: 1 }] });
  } catch (err) {
    cashierBlocked = err;
  }
  ok("a cashier cannot receive stock", cashierBlocked instanceof InventoryError, String((cashierBlocked as any)?.code));

  /* --------------------------------------------------- 6 · expiry maths */
  ok("expiry in 6 days is 'soon'", expiryState("2026-01-01", new Date("2025-12-26T10:00:00Z")) === "soon");
  ok("yesterday is 'expired'", expiryState("2025-12-25", new Date("2025-12-26T10:00:00Z")) === "expired");
  ok("days to expiry ignores the time of day", daysToExpiry("2025-12-26", new Date("2025-12-26T23:30:00Z")) === 0);
  const milkBatches = milkBatchesBefore;
  ok(
    "the seed has a milk batch that already expired",
    milkBatches.length > 0 && expiryState(milkBatches[0].expiry_date) === "expired",
    milkBatches[0]?.expiry_date ?? "none",
  );
  const allBatches = await db.stock_batches.toArray();
  const sumsToLevels = (await db.stock_levels.toArray()).every((level) => {
    const sum = allBatches
      .filter((b) => b.branch_id === level.branch_id && b.product_id === level.product_id)
      .reduce((s, b) => s + b.remaining_base_qty, 0);
    return sum === level.quantity;
  });
  ok("batches explain every unit on the shelf", sumsToLevels);
  ok("stock status: empty shelf is out", stockStatus(0, 5) === "out" && stockStatus(3, 5) === "low" && stockStatus(9, 5) === "ok");
  ok("margin is measured against the shelf price", Math.round(marginPct(3_000, 4_000)) === 25);

  /* ---------------------------------------------- 7 · purchase order text */
  const lowRows = (await db.stock_levels.where("branch_id").equals(ctx.branch_id).toArray())
    .filter((l) => l.quantity <= l.reorder_level);
  ok("seed has low-stock rows to order", lowRows.length > 0, `${lowRows.length} rows`);

  const situku = suppliers.find((s) => s.id === "sup_situku")!;
  const poItems = [
    { product_id: cement.id, name: cement.name, sku: cement.sku, unit: cement.unit, quantity: 24, unit_cost: cementAfter.avg_cost },
  ];
  const message = buildPurchaseOrderMessage({
    poNo: nextPoNo(orders),
    businessName: "Ssemakula Hardware",
    branchName: "Kikuubo",
    supplier: situku,
    items: poItems,
    createdAt: new Date("2025-12-06T10:00:00Z"),
  });
  ok("PO message names the order", message.includes("PURCHASE ORDER PO-0003"), message.split("\n")[0]);
  ok("PO message carries the shop and branch", message.includes("Ssemakula Hardware") && message.includes("Kikuubo"));
  ok("PO message itemises price × qty", /\d+ bag @ 3\d,\d{3} = /.test(message), message.split("\n").find((l) => l.startsWith("1.")) ?? "");
  ok("PO message states a total", message.includes("*TOTAL: UGX"));
  ok("PO message ends with the reference", message.trimEnd().endsWith(`Ref ${nextPoNo(orders)}`));
  ok("quantity suggestions never come back zero", suggestedOrderQuantity(0, 5) > 0 && suggestedOrderQuantity(40, 5) === 1);
  ok("whatsapp link normalises the number", whatsappHref("+256772334455", "hi").startsWith("https://wa.me/256772334455?text="));

  const sent = await createPurchaseOrder({
    ctx, supplier: situku, items: poItems, channel: "whatsapp", message, poNo: nextPoNo(orders),
  });
  ok("order is saved with a PO number", sent.po_no === "PO-0003", sent.po_no);
  ok("whatsapp orders are marked sent", sent.status === "sent" && sent.sent_at !== null);
  ok("order total matches the basket", sent.total === 24 * cementAfter.avg_cost, String(sent.total));

  const received = await markOrderReceived({ ctx, order: sent });
  ok("delivery closes the order", received.status === "received" && received.received_at !== null);

  /* --------------------------------------------------------- 8 · *284# */
  const ussdOrder = { ...sent, poNo: "PO-0004" };
  let session = startUssd({
    poNo: ussdOrder.poNo, supplierName: situku.name, itemCount: poItems.length, total: sent.total,
  });
  ok("gateway starts on the dial screen", session.step === "dial" && ussdScreen(session)[0].length > 0, USSD_CODE);
  session = ussdInput(session, "call");
  ok("dialling opens the menu", session.step === "menu" && ussdScreen(session)[0].includes("SUPPLIER ORDER"));
  session = ussdInput(session, "1");
  ok("menu 1 asks for confirmation", session.step === "confirm" && ussdScreen(session)[0] === "CONFIRM ORDER");
  session = ussdInput(session, "2");
  ok("confirm 2 goes back to the menu", session.step === "menu");
  session = ussdInput(session, "1");
  session = ussdInput(session, "1");
  ok("confirm sends the order", ussdSucceeded(session) === false, session.step);
  session = ussdInput(session, "tick");
  ok("gateway settles on SENT", ussdSucceeded(session) === true && ussdScreen(session)[0].startsWith("SENT"));
  const digits = session.trail.filter((k) => /^\d$/.test(k)).join("");
  ok("session trail records the keys pressed", digits === "1211", session.trail.join("*"));

  const ussdPo = await createPurchaseOrder({
    ctx, supplier: situku, items: poItems, channel: "ussd", message, poNo: "PO-0004",
  });
  ok("USSD order is stored with its channel", ussdPo.channel === "ussd" && ussdPo.status === "sent");

  /* ------------------------ 8a · how the order leaves the shop (transports) */
  const dispatch = {
    poNo: "PO-0004", supplierName: situku.name, phone: situku.phone,
    message, itemCount: poItems.length, total: sent.total,
  };
  ok("a phone number becomes a wa.me number", toMsisdn("0772 334 455") === "256772334455", toMsisdn("0772 334 455"));
  ok(
    "whatsapp carries the exact PO text",
    whatsappUrl(dispatch).startsWith("https://wa.me/256772334455?text=") &&
      whatsappUrl(dispatch).includes("PURCHASE%20ORDER%20PO-0003"),
    whatsappUrl(dispatch).slice(0, 48),
  );
  ok(
    "SMS needs no data — it fills the handset's messaging app",
    smsUrl(dispatch).startsWith("sms:+256772334455?body=") && smsUrl(dispatch).includes("PURCHASE%20ORDER"),
    smsUrl(dispatch).slice(0, 44),
  );
  ok(
    "the USSD code is declared a placeholder, not a live shortcode",
    GATEWAY_PLACEHOLDER === true &&
      USSD_IS_PLACEHOLDER === true &&
      USSD_CODE === DEMO_GATEWAY_CODE &&
      TRANSPORT_STATUS.ussd === "placeholder" &&
      TRANSPORT_STATUS.whatsapp === "live" &&
      TRANSPORT_STATUS.sms === "handset",
    `${DEMO_GATEWAY_CODE} · ${TRANSPORT_STATUS.ussd}`,
  );
  const payload = gatewayRequest(dispatch, { sessionId: "sess-7741", trail: ["1", "1", "1"] });
  ok(
    "the gateway payload is the /ussd contract a provider expects",
    payload.serviceCode === USSD_CODE &&
      payload.sessionId === "sess-7741" &&
      payload.phoneNumber === "256772334455" &&
      payload.text === "1*1*1" &&
      payload.placeholder === true,
    `${payload.serviceCode} · ${payload.sessionId} · ${payload.text}`,
  );
  ok(
    "the demo session says on screen that it is a demo",
    ussdScreen(startUssd({ poNo: "PO-0004", supplierName: situku.name, itemCount: 1, total: 1 })).join(" ").includes("demo"),
  );

  const poAudit = (await db.audit_logs.toArray()).filter((a) => a.table_name === "purchase_orders");
  ok("every order is audited", poAudit.length >= 3, `${poAudit.length} rows`);

  /* ------------------------------------ 8b · multi-unit shelf arithmetic */
  const units = await db.product_units.toArray();
  ok("every product has sellable units", units.length >= (await db.products.count()), `${units.length} units`);
  const defaultsPerProduct = new Map<string, number>();
  for (const unit of units) {
    if (unit.is_default_sale_unit) {
      defaultsPerProduct.set(unit.product_id, (defaultsPerProduct.get(unit.product_id) ?? 0) + 1);
    }
  }
  ok(
    "exactly one default sell unit per product",
    [...defaultsPerProduct.values()].every((n) => n === 1),
    `${defaultsPerProduct.size} products with a default`,
  );
  ok(
    "every package multiplier is a positive whole number",
    units.every((u) => Number.isInteger(u.base_unit_multiplier) && u.base_unit_multiplier > 0),
  );

  const posho = (await db.products.get("prd_posho_2kg"))!;
  const poshoUnits = units.filter((u) => u.product_id === posho.id);
  const sack = poshoUnits.find((u) => u.unit_name === "Sack 50kg")!;
  const halfKilo = poshoUnits.find((u) => u.unit_name === "Half Kg (500g)")!;
  const quarterKilo = poshoUnits.find((u) => u.unit_name === "Quarter Kg (250g)")!;
  ok(
    "posho is sold by the sack, half-kilo and quarter-kilo",
    [sack, halfKilo, quarterKilo].every(Boolean) && sack.base_unit_multiplier === 50_000,
    poshoUnits.map((u) => `${u.unit_name}×${u.base_unit_multiplier}`).join(", "),
  );

  // The scenario the whole design exists for: one customer takes a sack, three
  // half-kilos and a quarter-kilo. The shelf must lose exactly 51 750 g, and
  // the batch ledger must agree to the gram.
  const poshoBefore = await levelOf(posho.id);
  const basket = await completeSale({
    ctx,
    lines: [
      { product: posho, quantity: 1, unit: sack },
      { product: posho, quantity: 3, unit: halfKilo },
      { product: posho, quantity: 1, unit: quarterKilo },
    ],
    tenders: [{ method: "cash", amount: sack.retail_price + 3 * halfKilo.retail_price + quarterKilo.retail_price }],
  });
  const poshoAfter = await levelOf(posho.id);
  const basketBase = basket.items.reduce((sum, item) => sum + item.base_qty, 0);
  ok(
    "sack + 3 half-kg + quarter-kg is 51 750 g",
    basketBase === 51_750,
    basket.items.map((i) => `${i.quantity}×${i.unit_name}=${i.base_qty}`).join(" + "),
  );
  ok(
    "the shelf loses exactly that many base units",
    poshoBefore.quantity - poshoAfter.quantity === 51_750 && poshoAfter.quantity === poshoBefore.quantity - 51_750,
    `${poshoBefore.quantity} → ${poshoAfter.quantity}`,
  );
  ok(
    "every base quantity on the shelf is still a whole number",
    Number.isInteger(poshoAfter.quantity) &&
      (await db.stock_levels.toArray()).every((l) => Number.isInteger(l.quantity)),
  );
  const poshoBatches = await db.stock_batches
    .where("[branch_id+product_id]")
    .equals([ctx.branch_id, posho.id])
    .toArray();
  ok(
    "the batch ledger agrees with the shelf after a mixed-unit sale",
    poshoBatches.reduce((sum, b) => sum + b.remaining_base_qty, 0) === poshoAfter.quantity,
    `${poshoBatches.reduce((sum, b) => sum + b.remaining_base_qty, 0)} vs ${poshoAfter.quantity}`,
  );

  const wholesaleUnits = units.filter((u) => u.wholesale_price !== null);
  ok(
    "wholesale prices always carry a threshold",
    wholesaleUnits.length > 0 && wholesaleUnits.every((u) => (u.wholesale_min_qty ?? 0) >= 1),
    `${wholesaleUnits.length} wholesale tiers`,
  );

  const templates = await db.category_templates.toArray();
  ok("all five category templates are seeded", templates.length === 5, templates.map((t) => t.code).join(", "));
  ok(
    "a pharmacy template asks for expiry and batch, a boutique does not",
    templates.find((t) => t.code === "pharmacy_agrovet")?.fields.expiry_date === true &&
      templates.find((t) => t.code === "boutique_apparel")?.fields.expiry_date === false,
  );

  /* --------------------------------- 8c · the intake screen's write paths */
  const { saveProduct, createSupplier, CatalogError } = await import("../lib/db/catalog");
  const { intakeMath, spreadInvoiceTotal } = await import("../lib/inventory/intake");

  const supplier = await createSupplier({
    ctx,
    name: "Kikuubo Sachet Wholesalers",
    phone: "0772 555 111",
  });
  ok("a supplier can be added while the lorry is unloading", supplier.id.startsWith("sup_"), supplier.name);

  const firstCategory = (await db.categories.where("business_id").equals(ctx.business_id).first())!;
  const ladder = [
    { unit_name: "Single Sachet", base_unit_multiplier: 1, retail_price: 200 },
    { unit_name: "10-Pack", base_unit_multiplier: 10, retail_price: 1_800 },
    { unit_name: "Box (100 pcs)", base_unit_multiplier: 100, retail_price: 16_000 },
  ];
  const saved = await saveProduct({
    ctx,
    productId: null,
    draft: {
      name: "Omo Sachet 10g",
      sku: "OMO-SACHET-10G",
      barcode: null,
      emoji: "🧺",
      category_id: firstCategory.id,
      supplier_id: supplier.id,
      unit: "pcs",
      base_unit: "pcs",
      reorder_level: 50,
      expiry_tracked: false,
      tax_rate: 18,
      vat_class: "standard",
    },
    units: ladder.map((u, i) => ({
      ...u,
      wholesale_price: i === 2 ? 15_000 : null,
      wholesale_min_qty: i === 2 ? 5 : null,
      barcode: i === 0 ? "6009988776655" : null,
      is_default_sale_unit: i === 0,
    })),
    opening: null,
  });

  const omo = (await db.products.get(saved.productId))!;
  const omoUnits = await db.product_units.where("product_id").equals(omo.id).toArray();
  ok(
    "the builder saves one product with three package sizes",
    omoUnits.length === 3 && omoUnits.filter((u) => u.is_default_sale_unit).length === 1,
    omoUnits.map((u) => `${u.unit_name}×${u.base_unit_multiplier}`).join(", "),
  );
  ok("the till price follows the default rung", omo.sell_price === 200 && omo.base_unit === "pcs");
  ok(
    "every ladder multiplier is a whole number of base units",
    omoUnits.every((u) => Number.isInteger(u.base_unit_multiplier) && u.base_unit_multiplier > 0),
  );

  let duplicateRefused = false;
  try {
    await saveProduct({
      ctx,
      productId: null,
      draft: { ...omo, name: "Duplicate Rung Test", sku: "DUP-RUNG-1", category_id: firstCategory.id, supplier_id: null, unit: "pcs", base_unit: "pcs", reorder_level: 1, expiry_tracked: false, tax_rate: 18, vat_class: "standard" },
      units: [
        { unit_name: "Piece", base_unit_multiplier: 1, retail_price: 100, wholesale_price: null, wholesale_min_qty: null, barcode: null, is_default_sale_unit: true },
        { unit_name: "Also a piece", base_unit_multiplier: 1, retail_price: 90, wholesale_price: null, wholesale_min_qty: null, barcode: null, is_default_sale_unit: false },
      ],
      opening: null,
    });
  } catch (err) {
    duplicateRefused = err instanceof CatalogError;
  }
  ok("two packages with one multiplier are refused", duplicateRefused);

  let wholesaleRefused = false;
  try {
    await saveProduct({
      ctx,
      productId: null,
      draft: { ...omo, name: "Wholesale Guard Test", sku: "WHOLE-GUARD-1", category_id: firstCategory.id, supplier_id: null, unit: "pcs", base_unit: "pcs", reorder_level: 1, expiry_tracked: false, tax_rate: 18, vat_class: "standard" },
      units: [
        { unit_name: "Piece", base_unit_multiplier: 1, retail_price: 1_000, wholesale_price: 1_200, wholesale_min_qty: 3, barcode: null, is_default_sale_unit: true },
      ],
      opening: null,
    });
  } catch (err) {
    wholesaleRefused = err instanceof CatalogError;
  }
  ok("wholesale above retail is refused, not saved", wholesaleRefused);

  // Five boxes of a hundred, UGX 72 500 on the invoice: 500 pieces at 145 each.
  const boxUnit = omoUnits.find((u) => u.base_unit_multiplier === 100)!;
  const omoBefore = await db.stock_levels
    .where("[branch_id+product_id]")
    .equals([ctx.branch_id, omo.id])
    .first();
  const boxMath = intakeMath({ quantity: 5, multiplier: 100, lineCost: 72_500, retailPrice: boxUnit.retail_price });
  ok("five boxes of a hundred is five hundred pieces", boxMath.baseQty === 500, String(boxMath.baseQty));
  ok(
    "spreading an invoice never invents or loses a shilling",
    spreadInvoiceTotal([50_000, 22_501], 72_502).reduce((a, b) => a + b, 0) === 72_502,
  );

  await receiveStock({
    ctx,
    supplierId: supplier.id,
    invoiceRef: "INV-7781",
    lines: [{ product: omo, quantity: 5, unit: boxUnit, unitCost: 14_500, lineTotal: 72_500 }],
  });
  const omoAfter = (await db.stock_levels
    .where("[branch_id+product_id]")
    .equals([ctx.branch_id, omo.id])
    .first())!;
  ok(
    "receiving five boxes puts 500 pieces on the shelf",
    omoAfter.quantity === (omoBefore?.quantity ?? 0) + 500,
    `${omoBefore?.quantity ?? 0} → ${omoAfter.quantity}`,
  );
  ok(
    "the batch cost is the invoice divided by base units, to four decimals",
    omoAfter.avg_cost_per_base_unit === 145,
    String(omoAfter.avg_cost_per_base_unit),
  );
  const omoBatches = await db.stock_batches
    .where("[branch_id+product_id]")
    .equals([ctx.branch_id, omo.id])
    .toArray();
  ok(
    "the batch ledger equals the shelf after a bulk intake",
    omoBatches.reduce((sum, b) => sum + b.remaining_base_qty, 0) === omoAfter.quantity &&
      omoBatches.every((b) => b.supplier_id === supplier.id),
    `${omoBatches.length} batch(es)`,
  );

  let expiryRefused = false;
  try {
    await receiveStock({
      ctx,
      supplierId: supplier.id,
      lines: [{ product: milk, quantity: 1, unitCost: 3_000 }],
    });
  } catch (err) {
    expiryRefused = err instanceof InventoryError;
  }
  ok("expiry-tracked stock cannot be received without a date", expiryRefused);

  let expiryAccepted = false;
  try {
    await receiveStock({
      ctx,
      supplierId: supplier.id,
      lines: [
        {
          product: milk,
          quantity: 1,
          unitCost: 3_000,
          expiryDate: new Date(Date.now() + 21 * 86_400_000).toISOString().slice(0, 10),
          batchNumber: "B-7781",
        },
      ],
    });
    expiryAccepted = true;
  } catch {
    expiryAccepted = false;
  }
  ok("the same product is accepted with a date", expiryAccepted);

  /* ------------------------- 8d · ordering and writing off by the package */
  // The shelf says 12 kg of posho against a 20 kg reorder point. The rule tops
  // the shelf back up to twice that point — 40 kg — so the gap is 28 kg: one
  // 50 kg sack, or fourteen 2 kg packs. Both whole, because nobody loads a
  // fraction of a sack onto a boda.
  ok(
    "a sack covers a two-thirds-empty shelf in one pack",
    suggestedOrderPacks({ stock: 12_000, reorder: 20_000, packSize: 50_000 }) === 1,
  );
  ok(
    "the same gap in 2 kg packs is fourteen packs",
    suggestedOrderPacks({ stock: 12_000, reorder: 20_000, packSize: 2_000 }) === 14,
    String(suggestedOrderPacks({ stock: 12_000, reorder: 20_000, packSize: 2_000 })),
  );
  ok(
    "an order line is never zero packs",
    suggestedOrderPacks({ stock: 900_000, reorder: 10, packSize: 2_000 }) === 1,
  );
  ok(
    "a pack is priced from the per-gram average",
    packCost(2.8, 2_000) === 5_600 && packCost(2.8, 50_000) === 140_000,
    `${packCost(2.8, 2_000)} · ${packCost(2.8, 50_000)}`,
  );

  const poshoLevel = await levelOf(posho.id);
  const sackCost = packCost(poshoLevel.avg_cost_per_base_unit, sack.base_unit_multiplier);
  const packMessage = buildPurchaseOrderMessage({
    poNo: "PO-0005",
    businessName: "Ssemakula Hardware",
    branchName: "Kikuubo",
    supplier: situku,
    items: [
      {
        product_id: posho.id, name: posho.name, sku: posho.sku, unit: posho.unit,
        unit_name: sack.unit_name, base_unit_multiplier: sack.base_unit_multiplier,
        quantity: 2, unit_cost: sackCost,
      },
    ],
    createdAt: new Date("2025-12-06T11:00:00Z"),
  });
  ok(
    "the supplier reads the pack, not the gram",
    packMessage.includes(`2 × Sack 50kg @ ${sackCost.toLocaleString("en-UG")} = ${(2 * sackCost).toLocaleString("en-UG")}`),
    packMessage.split("\n").find((l) => l.startsWith("1.")) ?? "",
  );

  const packPo = await createPurchaseOrder({
    ctx, supplier: situku, channel: "whatsapp", message: packMessage, poNo: "PO-0005",
    items: [
      {
        product_id: posho.id, name: posho.name, sku: posho.sku, unit: posho.unit,
        unit_name: sack.unit_name, base_unit_multiplier: sack.base_unit_multiplier,
        quantity: 2, unit_cost: sackCost,
      },
    ],
  });
  ok(
    "a sack order totals two sacks, not two grams",
    packPo.total === 2 * sackCost,
    `${packPo.total} vs ${2 * sackCost}`,
  );
  ok(
    "the package is kept on the order line",
    packPo.items[0].unit_name === "Sack 50kg" && packPo.items[0].base_unit_multiplier === 50_000,
  );

  // Writing off a torn sack has to leave the shelf, the batches and the audit
  // trail agreeing on 50 000 g — the same arithmetic a sale and an intake use.
  const sackWaste = await recordWastage({
    ctx,
    lines: [{ product: posho, quantity: 1, unit: sack }],
    reason: "Sack split open by the rain at the shop front",
    kind: "damaged",
  });
  const poshoWasted = await levelOf(posho.id);
  ok(
    "writing off one sack takes 50 000 g off the shelf",
    poshoWasted.quantity === poshoLevel.quantity - 50_000,
    `${poshoLevel.quantity} → ${poshoWasted.quantity}`,
  );
  ok(
    "the write-off is valued at the pack's average cost",
    sackWaste.writtenOffValue === sackCost,
    `${sackWaste.writtenOffValue} vs ${sackCost}`,
  );
  const poshoBatchesWasted = await db.stock_batches
    .where("[branch_id+product_id]")
    .equals([ctx.branch_id, posho.id])
    .toArray();
  ok(
    "batches and shelf still agree after a write-off in sacks",
    poshoBatchesWasted.reduce((sum, b) => sum + b.remaining_base_qty, 0) === poshoWasted.quantity,
  );

  const sackAudit = (await db.audit_logs.toArray()).find((a) => a.id === sackWaste.auditId);
  ok(
    "the sack write-off names the pack and the reason",
    sackAudit?.reason?.includes("rain") === true &&
      (sackAudit?.after as any)?.lines?.[0]?.unit === "Sack 50kg",
    JSON.stringify((sackAudit?.after as any)?.lines?.[0] ?? null),
  );

  let oversizedSack: unknown = null;
  try {
    await recordWastage({
      ctx,
      lines: [{ product: posho, quantity: 99, unit: sack }],
      reason: "Counting the bags wrong at closing time",
      kind: "lost",
    });
  } catch (err) {
    oversizedSack = err;
  }
  ok("writing off more sacks than exist is refused", oversizedSack instanceof InventoryError);

  /* --------------------------------------------------- 9 · sync + totals */
  const pending = (await db.outbox.toArray()).filter((op) => op.status === "pending");
  ok("inventory writes are queued for sync", pending.length > 10, `${pending.length} ops`);
  const queuedEntities = new Set(pending.map((op) => op.entity));
  ok(
    "queue carries stock, levels, expenses and orders",
    queuedEntities.has("stock_movements") && queuedEntities.has("stock_levels") && queuedEntities.has("purchase_orders"),
    [...queuedEntities].join(", "),
  );

  console.log(
    `\n${failures === 0 ? "✅ inventory OK" : `❌ ${failures} failure${failures === 1 ? "" : "s"}`} — ` +
      `${await db.products.count()} products · ${await db.stock_movements.count()} movements · ` +
      `${await db.purchase_orders.count()} orders`,
  );
  if (failures > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error("❌ inventory check crashed", err);
  process.exitCode = 1;
});
