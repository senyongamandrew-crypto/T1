/**
 * Orders from a stranger's phone, and the board the shop answers them on.
 *
 * The rules worth pinning are the ones a customer would notice being broken:
 *
 *   · the guest's phone sends **choices**, and the shop's own catalogue decides
 *     the money — a tampered page cannot sell a steak for one shilling;
 *   · a finished side is refused ("Matooke has just run out"), not sold;
 *   · one table is one tab, so a second round joins the bill instead of opening
 *     a second one, and the kitchen gets a slip for each round;
 *   · the board's timer comes from `sent_at` and stops when the plate is ready;
 *   · refusing an order writes a sentence the guest can read and voids the lines,
 *     so a "no" cannot be billed later;
 *   · paying at the till closes the tab, serves the slip and leaves both pointing
 *     at the same sale — and the recipe still takes the chicken off the shelf.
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

/* ------------------------------------------------------------------ pure */

test("the guest picks the food; the shop's catalogue prices it", async () => {
  const { priceGuestPick, guestOrderProblem, guestOrderTotal, cleanTableCode } = await import(
    "../lib/orders/guest.ts"
  );

  const dish = {
    name: "Grilled Chicken",
    sell_price: 18_000,
    sold_out: false,
    role: "menu" as const,
    track_stock: false,
    choice_groups: [
      {
        id: "g1",
        title: "Select food",
        min_select: 1,
        max_select: 2,
        options: [
          { id: "o1", name: "Matooke", price_ugx: 0, available: true },
          { id: "o2", name: "Chips", price_ugx: 2000, available: true },
          { id: "o3", name: "Irish", price_ugx: 0, available: false },
        ],
      },
    ],
  };

  const chips = priceGuestPick(dish, { choices: [{ group_id: "g1", option_ids: ["o2"] }] }, (n) => String(n));
  assert.equal(chips.ok, true);
  if (!chips.ok) return;
  assert.equal(chips.unit_price, 20_000, "the price is the plate plus the upgrade");
  assert.deepEqual(chips.modifiers, ["Chips (+2000)"]);

  // A finished side is refused, whatever the phone claims.
  const irish = priceGuestPick(dish, { choices: [{ group_id: "g1", option_ids: ["o3"] }] }, String);
  assert.deepEqual(irish, { ok: false, problem: "sold_out" });

  // A skipped required group is not an order.
  assert.deepEqual(priceGuestPick(dish, {}, String), { ok: false, problem: "choices" });

  // The dish itself can be gone.
  assert.deepEqual(priceGuestPick({ ...dish, sold_out: true }, {}, String), {
    ok: false,
    problem: "sold_out",
  });
  assert.deepEqual(priceGuestPick(null, {}, String), { ok: false, problem: "missing" });
  // Raw stock is never sellable from a dining room.
  assert.deepEqual(priceGuestPick({ ...dish, role: "ingredient" }, {}, String), {
    ok: false,
    problem: "missing",
  });

  // The page's own arithmetic agrees with the shop's to the shilling.
  assert.equal(
    guestOrderTotal([
      { unit_price: 20_000, quantity: 1 },
      { unit_price: 5000, quantity: 2 },
    ]),
    30_000,
  );

  assert.equal(guestOrderProblem({ table_code: "", picks: [{ product_id: "p", quantity: 1 }] }), "table");
  assert.equal(guestOrderProblem({ table_code: "Table 4", picks: [] }), "empty");
  assert.equal(
    guestOrderProblem({ table_code: "Table 4", picks: [{ product_id: "p", quantity: 1 }], guest_phone: "12345" }),
    "phone",
    "a wrong number is worse than none — it is the CRM key",
  );
  assert.equal(
    guestOrderProblem({ table_code: "Table 4", picks: [{ product_id: "p", quantity: 1 }], guest_phone: "0772 401 882" }),
    null,
  );
  assert.equal(cleanTableCode("  Table   4 "), "Table 4");
});

test("the guest's four steps, and the shop's five states", async () => {
  const { guestStep, guestStepIndex, guestOrderDone, guestWaitMinutes } = await import(
    "../lib/orders/guest.ts"
  );
  assert.equal(guestStep("PENDING"), "RECEIVED");
  assert.equal(guestStep("PREPARING"), "PREPARING");
  assert.equal(guestStep("READY"), "READY");
  assert.equal(guestStep("SERVED"), "SERVED");
  assert.equal(guestStep("VOIDED"), "REJECTED");
  assert.equal(guestStepIndex("RECEIVED"), 0);
  assert.equal(guestStepIndex("SERVED"), 3);
  assert.equal(guestStepIndex("REJECTED"), -1);
  assert.equal(guestOrderDone("READY"), false);
  assert.equal(guestOrderDone("SERVED"), true);
  assert.equal(guestOrderDone("REJECTED"), true);
  assert.equal(guestWaitMinutes("2026-03-01T10:00:00.000Z", "2026-03-01T10:12:30.000Z"), 12);
  assert.equal(guestWaitMinutes("2026-03-01T10:12:00.000Z", "2026-03-01T10:00:00.000Z"), 0);
});

test("a card is one slip: its own plates, its own price, its own clock", async () => {
  const { buildLiveCard, liveBadgeCount, liveCounts, matchesLiveFilter, rejectProblem } = await import(
    "../lib/orders/live.ts"
  );

  const slip = {
    id: "slp1",
    business_id: "b",
    branch_id: "br",
    tab_id: "tab1",
    order_number: "0007",
    station_id: "pass",
    station_name: "Kitchen",
    status: "PENDING" as const,
    sent_by: "guest",
    sent_by_name: "Amina",
    sent_at: "2026-03-01T10:00:00.000Z",
    ready_at: null,
    served_at: null,
    tab_code: "Table 4",
    notes: "no salt",
    source: "qr" as const,
    sync_status: "pending" as const,
    version: 1,
    created_at: "2026-03-01T10:00:00.000Z",
    updated_at: "2026-03-01T10:00:00.000Z",
    deleted_at: null,
    last_device_id: null,
  };
  const tab = {
    ...slip,
    id: "tab1",
    code: "Table 4",
    seats: 2,
    status: "OPEN" as const,
    opened_by: "guest",
    opened_by_name: "Amina",
    opened_at: "2026-03-01T10:00:00.000Z",
    closed_at: null,
    sale_id: null,
    note: null,
    guest_name: "Amina",
    guest_phone: "+256772401882",
    customer_id: "cus1",
  };
  const line = (id: string, product: string, price: number, qty: number) => ({
    ...slip,
    id,
    tab_id: "tab1",
    product_id: `prd_${product}`,
    product_name: product,
    unit_price: price,
    qty,
    modifiers: ["Chips (+2,000)"],
    course: "MAIN" as const,
    station_id: "pass",
    sent_qty: qty,
    void_qty: 0,
    note: null,
  });
  const lines = [line("l1", "Grilled Chicken", 20_000, 1), line("l2", "Rolex", 5000, 2)];
  const item = (id: string, lineId: string, name: string, qty: number) => ({
    ...slip,
    id,
    slip_id: "slp1",
    tab_line_id: lineId,
    product_id: `prd_${name}`,
    product_name: name,
    qty,
    modifiers: ["Chips (+2,000)"],
    course: "MAIN" as const,
    void_reason: null,
  });

  const card = buildLiveCard({
    slip,
    items: [item("i1", "l1", "Grilled Chicken", 1), item("i2", "l2", "Rolex", 2)],
    lineById: new Map(lines.map((row) => [row.id, row])),
    tab,
    nowIso: "2026-03-01T10:04:12.000Z",
  });
  assert.equal(card.total, 30_000, "the slip's plates, not the table's bill");
  assert.equal(card.count, 3);
  assert.equal(card.wait, "04:12");
  assert.equal(card.status, "NEW");
  assert.equal(card.from_guest, true);
  assert.equal(card.guest_name, "Amina");
  assert.equal(card.paid, false);
  assert.equal(card.note, "no salt");

  // A ready plate stops counting, however long the waiter takes to carry it.
  const ready = buildLiveCard({
    slip: { ...slip, status: "READY", ready_at: "2026-03-01T10:05:00.000Z" },
    items: [item("i1", "l1", "Grilled Chicken", 1)],
    lineById: new Map(lines.map((row) => [row.id, row])),
    tab,
    nowIso: "2026-03-01T10:40:00.000Z",
  });
  assert.equal(ready.wait, "05:00", "the clock freezes when the kitchen says it is done");
  assert.equal(ready.band, "done");

  // A voided line is not on the plate and not on the bill.
  const voidedItem = { ...item("i3", "l2", "Rolex", 2), void_reason: "sent by mistake" };
  const afterVoid = buildLiveCard({
    slip: { ...slip, status: "PREPARING" },
    items: [item("i1", "l1", "Grilled Chicken", 1), voidedItem],
    lineById: new Map(lines.map((row) => [row.id, row])),
    tab,
    nowIso: "2026-03-01T10:10:00.000Z",
  });
  assert.equal(afterVoid.total, 20_000);
  assert.equal(afterVoid.status, "PREPARING");

  // The badge counts what needs a human: new and ready.
  assert.equal(liveBadgeCount(["NEW", "PREPARING", "READY", "SERVED", "REJECTED"]), 2);
  const counts = liveCounts([card, ready]);
  assert.equal(counts.all, 2);
  assert.equal(counts.new, 1);
  assert.equal(counts.ready, 1);
  assert.equal(matchesLiveFilter("SERVED", "completed"), true);
  assert.equal(matchesLiveFilter("REJECTED", "completed"), true);
  assert.equal(matchesLiveFilter("READY", "all"), true);
  assert.equal(rejectProblem("no"), "reason");
  assert.equal(rejectProblem("beef is finished"), null);
});

/* ------------------------------------------------------------- write path */

const ctx = {
  business_id: "biz_kampala_central",
  branch_id: "br_kikuubo",
  staff: { id: "usr_owner", full_name: "Ssemakula Andrew" },
  role: "owner" as const,
};

async function seedFood() {
  const { getDb } = await import("../lib/db/index.ts");
  const { buildSeed } = await import("../lib/db/seed/build.ts");
  const { saveDish } = await import("../lib/db/menu.ts");

  const db = getDb();
  for (const table of db.tables) await table.clear();
  const bundle = buildSeed(new Date());
  await db.businesses.bulkPut(bundle.businesses);
  await db.branches.bulkPut(bundle.branches);
  await db.categories.bulkPut(bundle.categories);
  await db.products.bulkPut(bundle.products);
  await db.stock_levels.bulkPut(bundle.stock_levels);
  await db.shifts.bulkPut(bundle.shifts);

  const business = bundle.businesses[0];
  await db.businesses.put({
    ...business,
    category: "food_beverage",
    settings: {
      ...business.settings,
      featureConfig: {
        categoryId: "food_beverage",
        enabledFeatures: ["recipe_bom", "table_tabs", "order_slips"],
        updatedAt: new Date().toISOString(),
      },
    },
  });

  const chicken = await saveDish({
    ctx,
    draft: {
      name: "Grilled Chicken",
      category_id: null,
      unit: "plate",
      price: 18_000,
      role: "menu",
      kind: "prepared",
      availability: true,
      choice_groups: [
        {
          id: "g1",
          title: "Select food",
          min_select: 1,
          max_select: 2,
          options: [
            { id: "o1", name: "Matooke", price_ugx: 0 },
            { id: "o2", name: "Chips", price_ugx: 2000 },
          ],
        },
      ],
    },
  });
  const rolex = await saveDish({
    ctx,
    draft: {
      name: "Rolex",
      category_id: null,
      unit: "plate",
      price: 5000,
      role: "menu",
      kind: "prepared",
      availability: true,
      choice_groups: [],
    },
  });
  const egg = await saveDish({
    ctx,
    draft: {
      name: "Eggs",
      category_id: null,
      unit: "pcs",
      price: 0,
      buying_price: 500,
      opening_qty: 20,
      role: "ingredient",
      kind: "prepared",
      availability: true,
      choice_groups: [],
    },
  });

  return { db, chickenId: chicken.productId, rolexId: rolex.productId, eggId: egg.productId };
}

test("a guest order opens the table, fires the slip and lands on the board", async () => {
  const { db, chickenId, rolexId } = await seedFood();
  const { placeGuestOrder, liveOrders, guestOrderTracker } = await import("../lib/db/orders.ts");

  const placed = await placeGuestOrder({
    business_id: ctx.business_id,
    branch_id: ctx.branch_id,
    table_code: "Table 4",
    guest_name: "Amina Nabukenya",
    guest_phone: "0772 401 882",
    note: "no salt",
    picks: [
      { product_id: chickenId, quantity: 1, choices: [{ group_id: "g1", option_ids: ["o2"] }] },
      { product_id: rolexId, quantity: 2 },
    ],
  });
  assert.equal(placed.total_ugx, 30_000);
  assert.equal(placed.item_count, 3);
  assert.equal(placed.order_number, "0001");
  assert.equal(placed.tab_code, "Table 4");

  const tab = await db.table_tabs.get(placed.tab_id);
  assert.equal(tab?.status, "OPEN");
  assert.equal(tab?.guest_name, "Amina Nabukenya");
  assert.equal(tab?.guest_phone, "+256772401882", "the number is normalised, not stored as typed");
  assert.ok(tab?.customer_id, "the phone links the guest to the CRM");

  const slip = await db.order_slips.get(placed.order_id);
  assert.equal(slip?.status, "PENDING");
  assert.equal(slip?.source, "qr");
  assert.equal(slip?.notes, "no salt");

  const lines = await db.table_tab_lines.where("tab_id").equals(placed.tab_id).toArray();
  assert.equal(lines.length, 2);
  const chickenLine = lines.find((line) => line.product_id === chickenId)!;
  assert.equal(chickenLine.unit_price, 20_000, "the upgrade is inside the line price");
  assert.deepEqual(chickenLine.modifiers, ["Chips (+2,000)"]);
  assert.equal(chickenLine.sent_qty, 1, "…and the kitchen already has it");

  const board = await liveOrders(ctx.branch_id, { now: new Date(placed.sent_at) });
  assert.equal(board.length, 1);
  assert.equal(board[0].status, "NEW");
  assert.equal(board[0].total, 30_000);
  assert.equal(board[0].count, 3);
  assert.equal(board[0].from_guest, true);
  assert.equal(board[0].note, "no salt");
  assert.equal(
    board[0].lines.some((row) => row.item.modifiers.includes("Chips (+2,000)")),
    true,
    "the choice travels to the kitchen's ticket",
  );

  // A second round is the same tab and a second slip — one bill, two tickets.
  const second = await placeGuestOrder({
    business_id: ctx.business_id,
    branch_id: ctx.branch_id,
    table_code: "table 4",
    picks: [{ product_id: rolexId, quantity: 1 }],
  });
  assert.equal(second.tab_id, placed.tab_id, "case and spacing do not open a second table");
  assert.notEqual(second.order_id, placed.order_id);
  assert.equal(await db.table_tabs.count(), 1);
  assert.equal((await liveOrders(ctx.branch_id)).length, 2);

  const tracker = await guestOrderTracker(placed.order_id);
  assert.equal(tracker?.status, "PENDING");
  assert.equal(tracker?.total_ugx, 30_000);
  assert.equal(tracker?.paid, false);
  assert.equal(tracker?.items.length, 2);
});

test("the guest's phone cannot buy what the kitchen has not got", async () => {
  const { chickenId } = await seedFood();
  const { placeGuestOrder, GuestOrderError } = await import("../lib/db/orders.ts");
  const { setDishAvailability } = await import("../lib/db/menu.ts");

  await setDishAvailability({ ctx, productId: chickenId, available: false });
  await assert.rejects(
    () =>
      placeGuestOrder({
        business_id: ctx.business_id,
        branch_id: ctx.branch_id,
        table_code: "Table 1",
        picks: [{ product_id: chickenId, quantity: 1, choices: [{ group_id: "g1", option_ids: ["o1"] }] }],
      }),
    (error: unknown) => error instanceof GuestOrderError && error.code === "sold_out",
  );
});

test("refusing an order tells the guest why and takes it off the bill", async () => {
  const { db, rolexId } = await seedFood();
  const { placeGuestOrder, liveOrders, rejectGuestOrder, guestOrderTracker } = await import(
    "../lib/db/orders.ts"
  );
  const placed = await placeGuestOrder({
    business_id: ctx.business_id,
    branch_id: ctx.branch_id,
    table_code: "Bar 2",
    picks: [{ product_id: rolexId, quantity: 1 }],
  });

  await rejectGuestOrder({ ctx, slipId: placed.order_id, reason: "we have run out of chapati" });
  const slip = await db.order_slips.get(placed.order_id);
  assert.equal(slip?.status, "VOIDED");
  assert.equal(slip?.void_reason, "we have run out of chapati");

  const lines = await db.table_tab_lines.where("tab_id").equals(placed.tab_id).toArray();
  assert.equal(lines[0].void_qty, 1, "a refused order can never be billed by accident");

  const tracker = await guestOrderTracker(placed.order_id);
  assert.equal(tracker?.status, "VOIDED");
  assert.equal(tracker?.void_reason, "we have run out of chapati");

  const board = await liveOrders(ctx.branch_id);
  assert.equal(board[0].status, "REJECTED");

  await assert.rejects(
    () => rejectGuestOrder({ ctx, slipId: placed.order_id, reason: "twice" }),
    /already refused/,
  );
});

test("accepting, readying and paying at the till close the loop — and still take the eggs", async () => {
  const { db, rolexId, eggId } = await seedFood();
  const { placeGuestOrder, liveOrders, settleOrderOnSale } = await import("../lib/db/orders.ts");
  const { advanceSlip } = await import("../lib/db/order-slips.ts");
  const { saveRecipe } = await import("../lib/db/recipes.ts");
  const { completeSale } = await import("../lib/db/pos.ts");

  await saveRecipe({
    ctx,
    draft: {
      output_product_id: rolexId,
      yield_qty: 1,
      yield_unit: "plate",
      prep_cost_estimate_ugx: 0,
      is_active: true,
      ingredients: [
        { raw_product_id: eggId, qty_required: 2, unit: "pcs", unit_multiplier: 1, waste_factor_pct: 0 },
      ],
    },
  });

  const placed = await placeGuestOrder({
    business_id: ctx.business_id,
    branch_id: ctx.branch_id,
    table_code: "Table 9",
    picks: [{ product_id: rolexId, quantity: 2 }],
  });

  await advanceSlip({ ctx, slipId: placed.order_id, to: "PREPARING" });
  assert.equal((await liveOrders(ctx.branch_id))[0].status, "PREPARING");
  await advanceSlip({ ctx, slipId: placed.order_id, to: "READY" });
  const ready = (await liveOrders(ctx.branch_id))[0];
  assert.equal(ready.status, "READY");
  assert.equal(ready.wait, "00:00");

  // The till rings up the same tab's lines and takes the money.
  const dish = await db.products.get(rolexId);
  const unit = await db.product_units.where("product_id").equals(rolexId).first();
  const sale = await completeSale({
    ctx,
    lines: [{ product: dish!, quantity: 2, unit, unitPrice: 5000, modifiers: [] }],
    tenders: [{ method: "cash", amount: 10_000 }],
  });
  await settleOrderOnSale({ ctx, tabId: placed.tab_id, saleId: sale.sale.id });

  const tab = await db.table_tabs.get(placed.tab_id);
  assert.equal(tab?.status, "CLOSED");
  assert.equal(tab?.sale_id, sale.sale.id);

  const slip = await db.order_slips.get(placed.order_id);
  assert.equal(slip?.status, "SERVED");

  const paid = (await liveOrders(ctx.branch_id))[0];
  assert.equal(paid.paid, true);
  assert.equal(paid.status, "SERVED");

  const level = await db.stock_levels
    .where("[branch_id+product_id]")
    .equals([ctx.branch_id, eggId])
    .first();
  assert.equal(level?.quantity, 16, "two rolexes took four eggs off the shelf at payment");
});
