/**
 * The kitchen split: menu items, raw stock, choices and the deduction.
 *
 * Four rules a bar and restaurant lives or dies by, and each one is cheap to
 * break and expensive to notice:
 *
 *   · **raw stock never reaches the till** — a waiter cannot sell a kilo of
 *     chicken, and a guest scanning the QR menu must not read the pantry;
 *   · **a dish with sides asks once** — tapping it opens the picker, the extras
 *     are added to the plate's own price, and two different combinations are two
 *     cart lines rather than one confused line of two;
 *   · **a sale takes the ingredients off the shelf** in the same local
 *     transaction that writes the receipt, and drives the row low without anyone
 *     pressing anything;
 *   · **a dish with no recipe still sells**, and stops selling when the kitchen
 *     says so — never because a shelf count it does not keep reads zero.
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

test("a row is a menu item unless it says otherwise", async () => {
  const { isMenuProduct, isIngredientProduct, roleOf, isSellable } = await import(
    "../lib/menu/kitchen.ts"
  );
  assert.equal(roleOf({}), "menu", "every product written before the split still sells");
  assert.equal(isMenuProduct({}), true);
  assert.equal(isIngredientProduct({ role: "ingredient" }), true);
  assert.equal(isMenuProduct({ role: "ingredient" }), false);

  // A prepared dish keeps no shelf count of its own, so stock cannot block it.
  assert.deepEqual(isSellable({ role: "menu", sold_out: false, track_stock: false }, 0), {
    ok: true,
    reason: null,
  });
  // The kitchen's own answer wins over any number.
  assert.deepEqual(isSellable({ role: "menu", sold_out: true, track_stock: false }, 99), {
    ok: false,
    reason: "sold_out",
  });
  // A counted item with an empty shelf is out.
  assert.deepEqual(isSellable({ role: "menu", sold_out: false, track_stock: true }, 0), {
    ok: false,
    reason: "empty",
  });
  assert.equal(isSellable({ role: "menu", sold_out: false, track_stock: true }, 3).ok, true);
});

test("sides: a cap, an extra, and words the kitchen can read", async () => {
  const {
    choiceExtra,
    choiceGroupsProblem,
    choiceGroupsOf,
    cleanChoiceGroups,
    describeSelection,
    emptySelection,
    groupRule,
    hasChoices,
    selectionKey,
    selectionProblem,
    toggleChoice,
  } = await import("../lib/menu/kitchen.ts");

  const sides = {
    id: "g1",
    title: "Choose up to 2 sides",
    min_select: 1,
    max_select: 2,
    options: [
      { id: "o1", name: "Matooke", price_ugx: 0 },
      { id: "o2", name: "Rice", price_ugx: 0 },
      { id: "o3", name: "Chips", price_ugx: 2000 },
    ],
  };
  const product = { choice_groups: [sides] };
  assert.equal(hasChoices(product), true);
  assert.equal(hasChoices({}), false, "a dish with no sides goes straight into the cart");
  assert.equal(choiceGroupsOf(product).length, 1);
  assert.deepEqual(groupRule(sides), { min: 1, max: 2 });

  let selection = emptySelection([sides]);
  assert.equal(selectionProblem([sides], selection), "chooseg1", "one side is required");

  selection = toggleChoice([sides], selection, "g1", "o3");
  assert.deepEqual(selection.g1, ["o3"]);
  assert.equal(choiceExtra([sides], selection), 2000, "chips cost two thousand more");
  assert.deepEqual(
    describeSelection([sides], selection, (amount) => `UGX ${amount.toLocaleString("en-UG")}`),
    ["Chips (+UGX 2,000)"],
    "the extra is on the line, so the receipt explains the price",
  );

  selection = toggleChoice([sides], selection, "g1", "o1");
  assert.deepEqual(selection.g1, ["o3", "o1"]);
  // A third tap at a cap of two replaces the oldest, never grows past the cap.
  selection = toggleChoice([sides], selection, "g1", "o2");
  assert.equal(selection.g1.length, 2);
  assert.deepEqual(selection.g1, ["o1", "o2"], "first choice out, newest kept");
  assert.equal(choiceExtra([sides], selection), 0);

  // Tapping the chosen one again un-chooses it.
  selection = toggleChoice([sides], selection, "g1", "o1");
  assert.deepEqual(selection.g1, ["o2"]);
  assert.equal(selectionProblem([sides], selection), null);

  // Two combinations are two keys; the same combination is the same key.
  const a = selectionKey([sides], { g1: ["o2", "o1"] });
  const b = selectionKey([sides], { g1: ["o1", "o2"] });
  assert.equal(a, b, "order of taps is not part of the order");
  assert.notEqual(a, selectionKey([sides], { g1: ["o3"] }));

  // Empty groups are dropped; a broken one is refused before it can be saved.
  const cleaned = cleanChoiceGroups([
    { id: "g2", title: "  ", min_select: 0, max_select: 1, options: [{ id: "x", name: "Rice", price_ugx: 0 }] },
    { id: "g3", title: "Drink", min_select: 0, max_select: 1, options: [{ id: "y", name: "  ", price_ugx: 0 }] },
    sides,
  ]);
  assert.deepEqual(cleaned.map((group) => group.id), ["g1"]);

  assert.equal(choiceGroupsProblem([]), null);
  assert.match(String(choiceGroupsProblem([{ ...sides, title: "" }])), /title/);
  assert.match(String(choiceGroupsProblem([{ ...sides, max_select: 0 }])), /maximum/);
  assert.match(String(choiceGroupsProblem([{ ...sides, min_select: 3, max_select: 2 }])), /minimum/);
  assert.match(
    String(choiceGroupsProblem([{ ...sides, options: [{ id: "z", name: "Chips", price_ugx: -1 }] }])),
    /negative/,
  );
});

test("the cart keeps two combinations apart and prices the extras in", async () => {
  const { addToCart, repriceLine, stepLine } = await import("../lib/pos/cart.ts");

  const dish = {
    id: "prd_rolex",
    name: "Rolex",
    sell_price: 5000,
    cost_price: 2500,
    base_unit: "plate" as const,
    track_stock: false,
    base_stock: 0,
    units: [],
    is_active: true,
  } as never;

  const first = addToCart({
    lines: [],
    product: dish,
    unit: null,
    unitPrice: 7000,
    modifiers: ["Chips (+UGX 2,000)"],
    choices: "g1:o3",
  });
  assert.equal(first.status, "added");
  assert.equal(first.lines[0].unitPrice, 7000);
  assert.deepEqual(first.lines[0].modifiers, ["Chips (+UGX 2,000)"]);

  // The same dish with a different side is a second line…
  const second = addToCart({
    lines: first.lines,
    product: dish,
    unit: null,
    unitPrice: 5000,
    modifiers: ["Matooke"],
    choices: "g1:o1",
  });
  assert.equal(second.lines.length, 2);

  // …and the same combination merges into the line it belongs to.
  const third = addToCart({
    lines: second.lines,
    product: dish,
    unit: null,
    unitPrice: 7000,
    modifiers: ["Chips (+UGX 2,000)"],
    choices: "g1:o3",
  });
  assert.equal(third.lines.length, 2);
  assert.equal(third.lines.find((line) => line.choices === "g1:o3")?.quantity, 2);

  // Stepping the quantity must not reprice the plate from the product: the
  // product has no "with chips" price to reprice from.
  const stepped = stepLine(third.lines, third.lines[0].key, 1);
  const steppedLine = stepped.find((line) => line.key === third.lines[0].key)!;
  assert.equal(steppedLine.unitPrice, third.lines[0].unitPrice);
  assert.equal(repriceLine(third.lines[0], 4).unitPrice, third.lines[0].unitPrice);
});

/* ------------------------------------------------------------- write path */

const ctx = {
  business_id: "biz_kampala_central",
  branch_id: "br_kikuubo",
  staff: { id: "usr_owner", full_name: "Ssemakula Andrew" },
  role: "owner" as const,
};

async function seedKitchen() {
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

  // A bar: the recipe book has to be on for the deduction to run at all.
  const business = bundle.businesses[0];
  await db.businesses.put({
    ...business,
    category: "food_beverage",
    settings: {
      ...business.settings,
      featureConfig: {
        categoryId: "food_beverage",
        enabledFeatures: ["recipe_bom", "prep_waste_logs", "expiry_tracking"],
        updatedAt: new Date().toISOString(),
      },
    },
  });
  return { db };
}

test("a dish is four answers, and chooses whether it holds stock", async () => {
  const { db } = await seedKitchen();
  const { saveDish, setDishAvailability, skuFromName, uniqueSku } = await import("../lib/db/menu.ts");

  // 1 · the ten-second dish: name, category, unit, price.
  const quick = await saveDish({
    ctx,
    draft: {
      name: "Posho & Beans",
      category_id: null,
      unit: "plate",
      price: 4000,
      role: "menu",
      kind: "prepared",
      availability: true,
      choice_groups: [],
    },
  });
  const dish = await db.products.get(quick.productId);
  assert.ok(dish);
  assert.equal(dish.name, "Posho & Beans");
  assert.equal(dish.sell_price, 4000);
  assert.equal(dish.base_unit, "plate");
  assert.equal(dish.role, "menu");
  assert.equal(dish.item_role, "MENU_ITEM", "the front door, written on the row");
  assert.equal(dish.track_stock, false, "a cooked plate does not count itself as stock");
  assert.equal(dish.sold_out, false);
  assert.match(dish.sku, /^DSH-POSHO-BEANS/);
  assert.equal(await db.product_units.where("product_id").equals(dish.id).count(), 1, "one rung: the plate");

  // 2 · sold out is one field, and it stays on the menu.
  await setDishAvailability({ ctx, productId: dish.id, available: false });
  assert.equal((await db.products.get(dish.id))?.sold_out, true);
  await setDishAvailability({ ctx, productId: dish.id, available: true });
  assert.equal((await db.products.get(dish.id))?.sold_out, false);

  // 3 · a direct item is counted: it has a shelf of its own.
  const bottle = await saveDish({
    ctx,
    draft: {
      name: "Nile Special",
      category_id: null,
      unit: "bottle",
      price: 5000,
      buying_price: 3500,
      opening_qty: 24,
      role: "menu",
      kind: "direct",
      availability: true,
      choice_groups: [],
    },
  });
  const drink = await db.products.get(bottle.productId);
  assert.equal(drink?.track_stock, true);
  const level = await db.stock_levels.where("product_id").equals(drink!.id).first();
  assert.equal(level?.quantity, 24, "the opening count is the shelf");

  // 4 · raw stock: buying price, kitchen unit, never a menu row.
  const chicken = await saveDish({
    ctx,
    draft: {
      name: "Chicken (whole)",
      category_id: null,
      unit: "kg",
      price: 0,
      buying_price: 12_000,
      opening_qty: 5,
      role: "ingredient",
      kind: "prepared",
      availability: true,
      choice_groups: [],
      reorder_level: 1,
    },
  });
  const raw = await db.products.get(chicken.productId);
  assert.equal(raw?.role, "ingredient");
  assert.equal(raw?.item_role, "RAW_INGREDIENT", "the back door, written on the row");
  assert.equal(raw?.track_stock, true);
  assert.match(raw!.sku, /^RAW-/);

  // 5 · SKUs stay unique without asking the cook for one.
  assert.equal(skuFromName("Rolex", "DSH"), "DSH-ROLEX");
  assert.equal(uniqueSku("DSH-ROLEX", ["DSH-ROLEX"]), "DSH-ROLEX-2");
  assert.equal(uniqueSku("DSH-ROLEX", ["dsh-rolex", "DSH-ROLEX-2"]), "DSH-ROLEX-3");
});

test("a sale deducts the recipe's ingredients, in the sale's own transaction", async () => {
  const { db } = await seedKitchen();
  const { saveDish } = await import("../lib/db/menu.ts");
  const { saveRecipe } = await import("../lib/db/recipes.ts");
  const { completeSale } = await import("../lib/db/pos.ts");

  const egg = await saveDish({
    ctx,
    draft: {
      name: "Eggs",
      category_id: null,
      unit: "pcs",
      price: 0,
      buying_price: 500,
      opening_qty: 40,
      role: "ingredient",
      kind: "prepared",
      availability: true,
      choice_groups: [],
      reorder_level: 6,
    },
  });
  const chapati = await saveDish({
    ctx,
    draft: {
      name: "Chapati",
      category_id: null,
      unit: "pcs",
      price: 0,
      buying_price: 800,
      opening_qty: 20,
      role: "ingredient",
      kind: "prepared",
      availability: true,
      choice_groups: [],
      reorder_level: 20,
    },
  });
  const rolex = await saveDish({
    ctx,
    draft: {
      name: "Rolex",
      category_id: null,
      unit: "plate",
      price: 5000,
      food_cost_ugx: 2600,
      role: "menu",
      kind: "prepared",
      availability: true,
      choice_groups: [],
    },
  });

  await saveRecipe({
    ctx,
    draft: {
      output_product_id: rolex.productId,
      yield_qty: 1,
      yield_unit: "plate",
      prep_cost_estimate_ugx: 2600,
      is_active: true,
      ingredients: [
        { raw_product_id: egg.productId, qty_required: 2, unit: "pcs", unit_multiplier: 1, waste_factor_pct: 0 },
        { raw_product_id: chapati.productId, qty_required: 1, unit: "pcs", unit_multiplier: 1, waste_factor_pct: 0 },
      ],
    },
  });

  const dish = await db.products.get(rolex.productId);
  const unit = await db.product_units
    .where("product_id")
    .equals(rolex.productId)
    .filter((row) => row.is_default_sale_unit)
    .first();
  assert.ok(dish && unit);

  const sale = await completeSale({
    ctx,
    lines: [
      {
        product: dish!,
        quantity: 1,
        unit,
        unitPrice: 5000,
        modifiers: ["Chips (+UGX 2,000)"],
      },
    ],
    tenders: [{ method: "cash", amount: 5000 }],
  });
  assert.equal(sale.sale.status, "completed");

  const eggLevel = await db.stock_levels
    .where("[branch_id+product_id]")
    .equals([ctx.branch_id, egg.productId])
    .first();
  assert.equal(eggLevel?.quantity, 38, "two eggs went into the rolex");
  const chapatiLevel = await db.stock_levels
    .where("[branch_id+product_id]")
    .equals([ctx.branch_id, chapati.productId])
    .first();
  assert.equal(chapatiLevel?.quantity, 19, "one chapati");

  const movement = await db.stock_movements
    .where("business_id")
    .equals(ctx.business_id)
    .filter((row) => row.reason === "recipe_deduction")
    .first();
  assert.ok(movement, "the deduction is a real movement, not a silent edit");
  assert.equal(movement!.reference_type, "sale");
  assert.equal(movement!.reference_id, sale.sale.id);

  // The kitchen's choices ride on the receipt line.
  const line = await db.sale_items.where("sale_id").equals(sale.sale.id).first();
  assert.deepEqual(line?.modifiers, ["Chips (+UGX 2,000)"]);

  // The chapati shelf has now crossed its reorder point, which is what turns the
  // stock row amber without anybody pressing a button.
  const { stockStatus } = await import("../lib/inventory/costing.ts");
  assert.equal(stockStatus(eggLevel!.quantity, 6), "ok", "plenty of eggs left");
  assert.equal(stockStatus(chapatiLevel!.quantity, 20), "low", "the alert follows the deduction");
});

test("a dish with no recipe still sells, and sold-out reaches the till and the menu", async () => {
  const { db } = await seedKitchen();
  const { saveDish } = await import("../lib/db/menu.ts");
  const { completeSale } = await import("../lib/db/pos.ts");
  const { buildMenuPayload } = await import("../lib/marketing/menu.ts");
  const { isMenuProduct } = await import("../lib/menu/kitchen.ts");

  const plain = await saveDish({
    ctx,
    draft: {
      name: "Plain Rice",
      category_id: null,
      unit: "plate",
      price: 3000,
      role: "menu",
      kind: "prepared",
      availability: true,
      choice_groups: [],
    },
  });
  const raw = await saveDish({
    ctx,
    draft: {
      name: "Rice (sack)",
      category_id: null,
      unit: "kg",
      price: 0,
      buying_price: 4000,
      opening_qty: 50,
      role: "ingredient",
      kind: "prepared",
      availability: true,
      choice_groups: [],
    },
  });

  const dish = await db.products.get(plain.productId);
  const unit = await db.product_units.where("product_id").equals(plain.productId).first();
  const sale = await completeSale({
    ctx,
    lines: [{ product: dish!, quantity: 1, unit, unitPrice: 3000 }],
    tenders: [{ method: "cash", amount: 3000 }],
  });
  assert.equal(sale.sale.status, "completed", "no recipe, no problem");
  assert.equal(
    await db.stock_movements
      .where("business_id")
      .equals(ctx.business_id)
      .filter((row) => row.reason === "recipe_deduction")
      .count(),
    0,
    "nothing to deduct",
  );

  // The public menu is a guest's menu: no pantry, and no sold-out dish promised.
  const business = (await db.businesses.get(ctx.business_id))!;
  const products = await db.products.where("business_id").equals(ctx.business_id).toArray();
  const levels = await db.stock_levels.where("branch_id").equals(ctx.branch_id).toArray();
  const branch = (await db.branches.get(ctx.branch_id)) ?? null;
  const publicItems = products.filter((row) => isMenuProduct(row));

  const payload = buildMenuPayload({
    business,
    branch,
    products,
    levels,
    categories: await db.categories.where("business_id").equals(ctx.business_id).toArray(),
    stations: [],
  });
  assert.equal(
    payload.items.some((item) => item.name === "Rice (sack)"),
    false,
    "raw stock is not on the dining-room menu",
  );
  assert.equal(payload.items.some((item) => item.id === raw.productId), false);
  assert.ok(publicItems.some((row) => row.id === plain.productId));

  await db.products.put({ ...dish!, sold_out: true });
  const after = buildMenuPayload({
    business,
    branch,
    products: await db.products.where("business_id").equals(ctx.business_id).toArray(),
    levels,
    categories: await db.categories.where("business_id").equals(ctx.business_id).toArray(),
    stations: [],
  });
  const listed = after.items.find((item) => item.id === plain.productId);
  assert.equal(listed?.available, false, "the kitchen's sold-out is the guest's sold-out");
});
