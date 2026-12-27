/**
 * The front door and the back door.
 *
 * A restaurant earns at the front — plates and sealed drinks sold to guests —
 * and spends at the back — meat, rice, oil, gas, a crate of soda. Every rule in
 * this file exists because the two doors touching is how a kitchen ends up
 * selling a kilo of raw beef or printing "0.0000" where a profit should be:
 *
 *   · **one classification, three answers** — `MENU_ITEM`, `BAR_RETAIL_ITEM`,
 *     `RAW_INGREDIENT` — derived from the row when it was written before the
 *     split, and written explicitly when it is saved now;
 *   · **raw stock is invisible to customers**, whatever switch it carries;
 *   · **a prepared dish never arrives on a lorry**, so Receive Stock never offers
 *     one and says where the ingredients belong instead;
 *   · **profit is period-level**: sales minus kitchen and bar purchases, then
 *     running costs — with no recipe required and no division by zero.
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

/* ------------------------------------------------------------------ doors */

test("every row lands on one of three doors, including the old ones", async () => {
  const { itemRoleOf, isFrontDoorItem, isReceivableItem, receivesInPacks } = await import(
    "../lib/menu/kitchen.ts"
  );

  // Written before the split: absent means "derive it".
  assert.equal(itemRoleOf({ role: "menu", unit: "plate", track_stock: false }), "MENU_ITEM");
  assert.equal(itemRoleOf({ role: "menu", unit: "bottle", track_stock: true }), "BAR_RETAIL_ITEM");
  assert.equal(itemRoleOf({ role: "menu", unit: "can", track_stock: true }), "BAR_RETAIL_ITEM");
  assert.equal(itemRoleOf({ role: "ingredient", unit: "kg", track_stock: true }), "RAW_INGREDIENT");
  // A bar price list is enough to know a menu row is a drink.
  assert.equal(
    itemRoleOf({ role: "menu", unit: "pcs", track_stock: true, serving_prices: [] }),
    "MENU_ITEM",
    "an empty price list decides nothing",
  );

  // Written now: the explicit answer wins, even if the shape says otherwise.
  assert.equal(itemRoleOf({ role: "menu", item_role: "RAW_INGREDIENT", unit: "plate" }), "RAW_INGREDIENT");

  // The doors themselves.
  assert.equal(isFrontDoorItem({ role: "menu", item_role: "MENU_ITEM" }), true);
  assert.equal(isFrontDoorItem({ role: "menu", item_role: "BAR_RETAIL_ITEM" }), true);
  assert.equal(isFrontDoorItem({ role: "ingredient" }), false);

  // What can arrive on a lorry: drinks and raw stock, never a cooked plate.
  assert.equal(isReceivableItem({ role: "menu", item_role: "MENU_ITEM", unit: "plate" }), false);
  assert.equal(isReceivableItem({ role: "menu", item_role: "BAR_RETAIL_ITEM", unit: "bottle" }), true);
  assert.equal(isReceivableItem({ role: "ingredient", unit: "kg" }), true);

  // And only packaged goods ask for package / pieces.
  assert.equal(receivesInPacks({ role: "ingredient" }), false);
  assert.equal(receivesInPacks({ role: "menu", item_role: "BAR_RETAIL_ITEM", unit: "bottle" }), true);
});

test("a raw ingredient is refused by every customer-facing predicate", async () => {
  const { isMenuProduct, isSellable, isRawIngredient, isPreparedDish } = await import(
    "../lib/menu/kitchen.ts"
  );
  const beef = { role: "ingredient" as const, unit: "kg" as const, track_stock: true };

  assert.equal(isRawIngredient(beef), true);
  assert.equal(isPreparedDish(beef), false);
  assert.equal(isMenuProduct(beef), false, "the till never offers raw stock");
  assert.equal(isSellable(beef, 99).ok, false, "not even with a full shelf");

  // The guest price path refuses it as if it were not there.
  const { priceGuestPick } = await import("../lib/orders/guest.ts");
  const priced = priceGuestPick(
    { name: "Beef", sell_price: 18_000, sold_out: false, role: "ingredient", track_stock: true, choice_groups: [] },
    { choices: [] },
  );
  assert.deepEqual(priced, { ok: false, problem: "missing" });
});

/* ------------------------------------------------------------------ profit */

function sale(id: string, total: number, at: Date, status: "completed" | "voided" = "completed") {
  return {
    id,
    business_id: "biz",
    branch_id: "br",
    sale_no: id,
    status,
    subtotal: total,
    discount_total: 0,
    tax_total: 0,
    total,
    sale_at: at.toISOString(),
    deleted_at: null,
  } as unknown as import("../types/domain.ts").Sale;
}

function expense(id: string, amount: number, category: string, at: Date, deleted = false) {
  return {
    id,
    business_id: "biz",
    branch_id: "br",
    category,
    description: id,
    amount,
    payment_method: "cash",
    paid_to: null,
    spent_by: "usr_owner",
    spent_by_name: "Owner",
    spent_at: at.toISOString(),
    receipt_ref: null,
    is_recurring: false,
    deleted_at: deleted ? at.toISOString() : null,
  } as unknown as import("../types/domain.ts").Expense;
}

test("the acceptance sum: 750,000 sold against 300,000 bought is 450,000 gross", async () => {
  const { computePnl, isCogsCategory } = await import("../lib/ledgers/pnl.ts");
  const now = new Date("2026-12-06T20:00:00.000Z");

  assert.equal(isCogsCategory("stock_purchase"), true, "kitchen and bar purchases are COGS");
  assert.equal(isCogsCategory("rent"), false);
  assert.equal(isCogsCategory("salaries"), false);

  const pnl = computePnl({
    sales: [sale("s1", 500_000, now), sale("s2", 250_000, now)],
    expenses: [expense("e1", 300_000, "stock_purchase", now)],
    period: "today",
    now,
  });

  assert.equal(pnl.revenue, 750_000);
  assert.equal(pnl.cogs, 300_000);
  assert.equal(pnl.grossProfit, 450_000, "gross profit is the two doors subtracted");
  assert.equal(pnl.operating, 0);
  assert.equal(pnl.netProfit, 450_000, "no overhead recorded, no overhead guessed");
  assert.equal(pnl.grossMarginPct, 60);
  assert.equal(pnl.salesCount, 2);
  assert.equal(pnl.cogsCount, 1);
});

test("running costs come off gross profit, and voids are not revenue", async () => {
  const { computePnl } = await import("../lib/ledgers/pnl.ts");
  const now = new Date("2026-12-06T20:00:00.000Z");

  const pnl = computePnl({
    sales: [
      sale("s1", 400_000, now),
      sale("s2", 350_000, now),
      sale("void", 900_000, now, "voided"),
    ],
    expenses: [
      expense("cogs", 300_000, "stock_purchase", now),
      expense("rent", 120_000, "rent", now),
      expense("power", 30_000, "utilities", now),
      expense("gone", 500_000, "rent", now, true),
    ],
    period: "today",
    now,
  });

  assert.equal(pnl.revenue, 750_000, "a voided sale never paid anyone");
  assert.equal(pnl.cogs, 300_000);
  assert.equal(pnl.operating, 150_000);
  assert.equal(pnl.grossProfit, 450_000);
  assert.equal(pnl.netProfit, 300_000);
  assert.deepEqual(
    pnl.byCategory.map((row) => row.category),
    ["stock_purchase", "rent", "utilities"],
  );
});

test("the window is the period asked for, not everything ever recorded", async () => {
  const { computePnl, pnlWindow } = await import("../lib/ledgers/pnl.ts");
  const now = new Date("2026-12-06T20:00:00.000Z");
  const today = pnlWindow("today", now);
  const month = pnlWindow("month", now);

  assert.ok(month.from < today.from, "a month starts before this morning");

  const pnl = computePnl({
    sales: [sale("old", 100_000, new Date("2026-09-01T10:00:00.000Z")), sale("now", 40_000, now)],
    expenses: [expense("old", 90_000, "stock_purchase", new Date("2026-09-01T10:00:00.000Z"))],
    period: "today",
    now,
  });
  assert.equal(pnl.revenue, 40_000, "last quarter's takings are not today's");
  assert.equal(pnl.cogs, 0);
  assert.equal(pnl.grossMarginPct, 100);
});

/* ------------------------------------------------------------------ db rows */

const ctx = {
  business_id: "biz_kampala_central",
  branch_id: "br_kikuubo",
  staff: { id: "usr_owner", full_name: "Ssemakula Andrew" },
  role: "owner" as const,
};

async function seedShop() {
  const { getDb } = await import("../lib/db/index.ts");
  const { buildSeed } = await import("../lib/db/seed/build.ts");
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
        enabledFeatures: ["recipe_bom", "prep_waste_logs"],
        updatedAt: new Date().toISOString(),
      },
    },
  });
  return { db };
}

test("saving an item writes its door, and receiving moves only what can arrive", async () => {
  const { db } = await seedShop();
  const { saveDish } = await import("../lib/db/menu.ts");
  const { receiveStock } = await import("../lib/db/inventory.ts");

  const raw = await saveDish({
    ctx,
    draft: {
      name: "Raw Beef",
      category_id: null,
      unit: "kg",
      price: 0,
      buying_price: 18_000,
      opening_qty: 5,
      role: "ingredient",
      kind: "prepared",
      availability: true,
      choice_groups: [],
      show_on_qr_menu: true,
      reorder_level: 2,
    },
  });
  const beef = (await db.products.get(raw.productId))!;
  assert.equal(beef.item_role, "RAW_INGREDIENT");

  const dish = await saveDish({
    ctx,
    draft: {
      name: "Beef Stew",
      category_id: null,
      unit: "plate",
      price: 12_000,
      role: "menu",
      kind: "prepared",
      availability: true,
      choice_groups: [],
    },
  });
  assert.equal((await db.products.get(dish.productId))!.item_role, "MENU_ITEM");

  const soda = await saveDish({
    ctx,
    draft: {
      name: "Nile Special",
      category_id: null,
      unit: "bottle",
      price: 4_000,
      barcode: "7001234",
      buying_price: 2_800,
      opening_qty: 0,
      role: "menu",
      kind: "direct",
      availability: true,
      choice_groups: [],
      reorder_level: 12,
    },
  });
  const bottle = (await db.products.get(soda.productId))!;
  assert.equal(bottle.item_role, "BAR_RETAIL_ITEM");
  assert.equal(bottle.track_stock, true, "a sealed drink owns its shelf");
  assert.equal(bottle.barcode, "7001234", "a drink carries the sticker the crate carries");

  // A crate of 24, so the delivery can arrive the way it really does.
  const rung = await db.product_units.where("product_id").equals(soda.productId).first();
  assert.ok(rung);
  await db.product_units.put({
    ...rung!,
    id: `${rung!.id}_crate`,
    unit_name: "Crate (24)",
    base_unit_multiplier: 24,
    retail_price: 96_000,
    is_default_sale_unit: false,
  });
  const crate = (await db.product_units.get(`${rung!.id}_crate`))!;

  const beefRung = await db.product_units.where("product_id").equals(raw.productId).first();
  assert.ok(beefRung);

  // One delivery, two doors: a crate of beer for the bar and two kilos of beef
  // for the kitchen. Both are stock; only one of them can ever be sold.
  await receiveStock({
    ctx,
    supplierId: null,
    note: "Two crates and the butcher's",
    paid: true,
    method: "cash",
    lines: [
      {
        product: bottle,
        quantity: 2,
        unit: crate,
        unitCost: 67_200,
        lineTotal: 134_400,
        retailPrice: 96_000,
      },
      {
        product: beef,
        quantity: 2,
        unit: beefRung!,
        unitCost: 18_000,
        lineTotal: 36_000,
        retailPrice: 0,
      },
    ],
  });

  const level = await db.stock_levels.where("product_id").equals(soda.productId).first();
  assert.equal(level?.quantity, 48, "two crates are 48 bottles on the shelf, not two");
  assert.equal(Math.round(level!.avg_cost_per_base_unit), 2_800, "the cost per bottle is still a bottle's");

  // The money that left the drawer posts as kitchen and bar purchases — COGS,
  // never overhead — and it is one receipt covering both doors.
  const expenses = await db.expenses.where("branch_id").equals(ctx.branch_id).toArray();
  assert.equal(expenses.length, 1);
  assert.equal(expenses[0].category, "stock_purchase");
  assert.equal(expenses[0].amount, 134_400 + 36_000);

  // The receipt is tied to the drawer that paid it, so the cash-up can list it.
  const openShift = (await db.shifts.where("branch_id").equals(ctx.branch_id).toArray()).find(
    (row) => row.status === "open",
  );
  assert.equal(expenses[0].shift_id ?? null, openShift?.id ?? null);

  const beefLevel = await db.stock_levels.where("product_id").equals(raw.productId).first();
  assert.equal(beefLevel?.quantity, 7, "five kilos on hand plus two from the butcher");
});

test("raw stock never reaches the guest's phone, even with the QR switch on", async () => {
  const { db } = await seedShop();
  const { saveDish } = await import("../lib/db/menu.ts");
  const { publishMenu } = await import("../lib/db/marketing.ts");

  // The owner said "show it" — the wrong answer does not unlock the door.
  const raw = await saveDish({
    ctx,
    draft: {
      name: "Cooking Oil 20L",
      category_id: null,
      unit: "litre",
      price: 0,
      buying_price: 8_000,
      opening_qty: 20,
      role: "ingredient",
      kind: "prepared",
      availability: true,
      choice_groups: [],
      show_on_qr_menu: true,
      reorder_level: 4,
    },
  });
  const oil = (await db.products.get(raw.productId))!;
  assert.equal(oil.show_on_qr_menu, true, "the flag is on the row…");

  const published = await publishMenu(ctx);
  assert.equal(
    published.payload.items.some((item) => item.id === oil.id),
    false,
    "…and the guest page still does not carry it",
  );

  // A drink on the same page proves the page was published at all.
  const soda = await saveDish({
    ctx,
    draft: {
      name: "Club Soda",
      category_id: null,
      unit: "bottle",
      price: 3_000,
      role: "menu",
      kind: "direct",
      availability: true,
      choice_groups: [],
    },
  });
  const republished = await publishMenu(ctx);
  assert.ok(republished.payload.items.some((item) => item.id === soda.productId));
  assert.equal(republished.payload.items.some((item) => item.id === oil.id), false);
});
