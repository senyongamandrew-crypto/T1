/**
 * The pass, the recipe book, the bays and the pumps.
 *
 * Four engines that a restaurant and a forecourt run all day, and the parts a
 * shop actually argues about:
 *
 *   · **the pass**: a second fire sends only what is new, a fired plate can only
 *     be voided (with a reason and a manager) and the station is told;
 *   · **the recipe**: a plate takes (qty × (1 + waste) ÷ yield) off the shelf, the
 *     margin is computed from today's raw prices, and a sale never blocks because
 *     a raw material is at zero — it goes negative and is reported;
 *   · **the bays**: the price comes from the vehicle's size, the split must total
 *     exactly 100, and the payouts add up to the job to the shilling;
 *   · **the pumps**: the meter is continuous, litres = closing − opening −
 *     returned, the tank comes down by exactly that, and the dipstick is compared
 *     rather than copied over.
 *
 * The arithmetic is pinned without a browser first; then each engine is run on a
 * fake IndexedDB, because the guarantees that matter (only the delta is fired, the
 * tank moved once) are transaction guarantees and not function guarantees.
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
  clear: () => void memory.clear(),
};

test("the pass sends the delta, colours the wait, and never rewrites a void", async () => {
  const {
    PASS_LIMITS,
    canAdvance,
    formatWait,
    liveQty,
    nextSlipStatus,
    openSlipCount,
    orderNumber,
    pendingQty,
    sendPlan,
    slipItemLine,
    stationNameProblem,
    tabCodeProblem,
    tabTotal,
    unsentTotal,
    voidProblem,
    waitBand,
    slipSeconds,
  } = await import("../lib/orders/pass.ts");

  type Draft = {
    id?: string;
    product_name?: string;
    qty?: number;
    sent_qty?: number;
    void_qty?: number;
    course?: "STARTER" | "MAIN" | "DRINK";
    station_id?: string | null;
  };
  const line = (over: Draft = {}) => ({
    id: "l1",
    product_id: "p1",
    product_name: "Steak",
    qty: 2,
    sent_qty: 0,
    void_qty: 0,
    modifiers: [] as string[],
    course: "MAIN" as const,
    station_id: "grill",
    note: null,
    ...over,
  });

  // The delta: ordered minus voided minus already fired, never below zero.
  assert.equal(pendingQty(line()), 2);
  assert.equal(pendingQty(line({ sent_qty: 2 })), 0);
  assert.equal(pendingQty(line({ qty: 2, sent_qty: 2, void_qty: 1 })), 0);
  assert.equal(pendingQty(line({ qty: 3, sent_qty: 1, void_qty: 1 })), 1);
  assert.equal(pendingQty(line({ qty: 2, sent_qty: 5 })), 0);

  // A fire groups by station and carries only the unfired quantity.
  const plan = sendPlan([line(), line({ id: "l2", product_name: "Beer", course: "DRINK", station_id: "bar", qty: 3, sent_qty: 0 })], null);
  assert.deepEqual(
    plan.map((group) => [group.station_id, group.items.reduce((sum, item) => sum + item.qty, 0)]),
    [
      ["grill", 2],
      ["bar", 3],
    ],
  );
  // The second fire of the same tab is empty — that is the whole feature.
  assert.deepEqual(sendPlan([line({ sent_qty: 2 })]), []);
  // A line with no station goes to the shop's single pass when there is one.
  assert.deepEqual(sendPlan([line({ station_id: null, qty: 1 })], "kitchen"), [
    { station_id: "kitchen", items: [{ line: line({ station_id: null, qty: 1 }), qty: 1 }] },
  ]);
  assert.equal(unsentTotal([line(), line({ id: "l2", qty: 5, sent_qty: 1 })]), 6);

  // Money on the tab counts what is live, not what was voided away.
  assert.equal(tabTotal([{ qty: 2, void_qty: 0, unit_price: 15_000 }, { qty: 3, void_qty: 1, unit_price: 5_000 }]), 40_000);
  assert.equal(liveQty({ qty: 3, void_qty: 3 }), 0);

  const t0 = "2026-03-01T19:00:00.000Z";
  assert.equal(waitBand(t0, "2026-03-01T19:14:59.000Z"), "calm");
  assert.equal(waitBand(t0, "2026-03-01T19:15:00.000Z"), "warm");
  assert.equal(waitBand(t0, "2026-03-01T19:24:59.000Z"), "warm");
  assert.equal(waitBand(t0, "2026-03-01T19:25:00.000Z"), "late");
  assert.equal(waitBand(t0, "2026-03-01T19:59:00.000Z", "READY"), "done");
  assert.equal(waitBand(t0, "2026-03-01T19:59:00.000Z", "PREPARING", "2026-03-01T19:10:00.000Z"), "calm");
  assert.equal(slipSeconds(t0, "2026-03-01T19:07:35.000Z"), 455);
  assert.equal(formatWait(455), "07:35");
  assert.equal(formatWait(4_055), "1:07:35");

  // The ladder only goes forward, one step at a time.
  assert.equal(nextSlipStatus("PENDING"), "PREPARING");
  assert.equal(nextSlipStatus("PREPARING"), "READY");
  assert.equal(nextSlipStatus("READY"), "SERVED");
  assert.equal(nextSlipStatus("SERVED"), null);
  assert.equal(nextSlipStatus("VOIDED"), null);
  assert.equal(canAdvance("PENDING", "PREPARING"), true);
  assert.equal(canAdvance("PENDING", "READY"), false);

  assert.equal(orderNumber(7), "0007");
  assert.equal(orderNumber(1_234), "1234");
  assert.equal(openSlipCount([{ status: "PENDING" }, { status: "SERVED" }, { status: "VOIDED" }, { status: "READY" }]), 2);

  // A void needs a reason, and needs somebody senior once the station has it.
  assert.match(voidProblem("", true, true)!, /why/i);
  assert.match(voidProblem("sent by mistake", false, false)!, /manager/i);
  assert.equal(voidProblem("sent by mistake", true, false), null);
  assert.equal(voidProblem("customer left before it came", false, true), null);

  assert.match(stationNameProblem("K")!, /Name the station/);
  assert.match(stationNameProblem("x".repeat(PASS_LIMITS.maxStationName + 1))!, /too long/);
  assert.equal(stationNameProblem("Grill"), null);
  assert.equal(tabCodeProblem("Table 4"), null);
  assert.match(tabCodeProblem("T")!, /Name the table/);
  assert.equal(
    slipItemLine({ qty: 2, product_name: "Steak", course: "MAIN", modifiers: ["no onions"] }),
    "2 × Steak · MAIN · no onions",
  );
});

test("a recipe costs a plate from today's raws and takes exactly its share", async () => {
  const {
    RECIPE_LIMITS,
    batchTakes,
    batchYield,
    costDriftPct,
    ingredientBaseQty,
    marginBand,
    marginPct,
    pantryAlerts,
    perUnitBaseQty,
    plateCost,
    recipeProblem,
    saleTakes,
    withWaste,
  } = await import("../lib/recipes/cost.ts");

  const beef = {
    id: "rin1",
    business_id: "b",
    branch_id: "br",
    recipe_id: "rec1",
    raw_product_id: "beef",
    raw_product_name: "Beef",
    qty_required: 0.25,
    unit: "kg",
    unit_multiplier: 1_000,
    waste_factor_pct: 10,
    sync_status: "pending" as const,
    version: 1,
    created_at: "",
    updated_at: "",
    deleted_at: null,
    last_device_id: null,
  };
  const salt = {
    ...beef,
    id: "rin2",
    raw_product_id: "salt",
    raw_product_name: "Salt",
    qty_required: 150,
    unit: "ml",
    unit_multiplier: 1,
    waste_factor_pct: 0,
  };

  // 0.250 kg is 250 g; 10% waste makes it 275 g; a 10-plate yield is 27.5 g a plate.
  assert.equal(ingredientBaseQty(beef), 250);
  assert.equal(withWaste(250, 10), 275);
  assert.equal(perUnitBaseQty(beef, 10), 27.5);
  assert.equal(perUnitBaseQty(salt, 10), 15);
  // Waste is an allowance, not a free-for-all.
  assert.equal(withWaste(250, 90), 375);
  assert.equal(withWaste(250, -5), 250);

  // Four plates take 110 g of beef and 60 ml of salt.
  assert.deepEqual(saleTakes([beef, salt], 10, 4), [
    { product_id: "beef", quantity: 110 },
    { product_id: "salt", quantity: 60 },
  ]);
  assert.deepEqual(saleTakes([beef], 10, 0), []);
  // One run takes the whole pot, waste included, whatever the yield.
  assert.deepEqual(batchTakes([beef, salt], 1), [
    { product_id: "beef", quantity: 275 },
    { product_id: "salt", quantity: 150 },
  ]);
  assert.deepEqual(batchTakes([beef], 2), [{ product_id: "beef", quantity: 550 }]);
  assert.equal(batchYield({ yield_qty: 10 }, 3), 30);

  // 27.5 g of beef at 12 UGX/g is 330; 15 ml of salt at 2 is 30. A plate is 360.
  const costs = new Map([
    ["beef", 12],
    ["salt", 2],
  ]);
  const cost = plateCost([beef, salt], 10, costs);
  assert.equal(cost.cost_ugx, 360);
  assert.equal(cost.batch_cost_ugx, 3_600);
  assert.deepEqual(
    cost.lines.map((line) => [line.product_id, line.base_qty, line.cost_ugx]),
    [
      ["beef", 27.5, 330],
      ["salt", 15, 30],
    ],
  );

  // 2 000 on the menu against 360 of beef and salt is an 82% margin.
  assert.equal(marginPct(2_000, 360), 82);
  assert.equal(marginBand(82), "healthy");
  assert.equal(marginBand(25), "thin");
  assert.equal(marginBand(5), "critical");
  assert.equal(marginBand(-4), "loss");
  assert.equal(marginPct(0, 100), 0);
  // A supplier's rise shows up as drift against what the recipe was written at.
  assert.equal(costDriftPct(3_000, 3_600), 20);
  assert.equal(costDriftPct(0, 3_600), 0);

  assert.deepEqual(pantryAlerts([{ product_id: "a", product_name: "Onion", quantity: -2 }, { product_id: "b", product_name: "Salt", quantity: 5 }]).map((row) => row.product_id), ["a"]);

  const good = {
    output_product_id: "dish",
    yield_qty: 10,
    yield_unit: "plate",
    ingredients: [beef, salt].map((row) => ({
      raw_product_id: row.raw_product_id,
      qty_required: row.qty_required,
      unit: row.unit,
      unit_multiplier: row.unit_multiplier,
      waste_factor_pct: row.waste_factor_pct,
    })),
  };
  assert.equal(recipeProblem(good), null);
  assert.match(recipeProblem({ ...good, output_product_id: "" })!, /menu item/);
  assert.match(recipeProblem({ ...good, yield_qty: 0 })!, /at least one unit/);
  assert.match(recipeProblem({ ...good, ingredients: [] })!, /raw material/);
  assert.match(
    recipeProblem({ ...good, ingredients: [{ ...good.ingredients[0], raw_product_id: "dish" }] })!,
    /cannot be made of itself/,
  );
  assert.match(
    recipeProblem({ ...good, ingredients: [good.ingredients[0], good.ingredients[0]] })!,
    /already in the recipe/,
  );
  assert.match(recipeProblem({ ...good, ingredients: [{ ...good.ingredients[0], qty_required: 0 }] })!, /above zero/);
  assert.match(
    recipeProblem({ ...good, ingredients: [{ ...good.ingredients[0], waste_factor_pct: RECIPE_LIMITS.maxWastePct + 1 }] })!,
    /waste allowance/,
  );
});

test("a bay resolves the size's price and pays exactly one hundred percent", async () => {
  const {
    BAY_LIMITS,
    bayColour,
    baySeconds,
    bayStatusForJob,
    cleanPlate,
    closeProblem,
    commissionProblem,
    commissionSum,
    jobTotal,
    payouts,
    plateProblem,
    priceFor,
    servicesTotal,
  } = await import("../lib/bays/pricing.ts");

  const tariff = { prices: { BODA: 5_000, SEDAN: 10_000, SUV: 15_000, TRUCK: 25_000 } };
  assert.equal(priceFor(tariff, "BODA"), 5_000);
  assert.equal(priceFor(tariff, "TRUCK"), 25_000);
  // A blank size falls back to a price the shop actually set, never to zero.
  assert.equal(priceFor({ prices: { BODA: 0, SEDAN: 0, SUV: 0, TRUCK: 0 } }, "TRUCK"), 0);
  assert.equal(priceFor({ prices: { BODA: 4_000, SEDAN: 10_000, SUV: 0, TRUCK: 0 } }, "SUV"), 10_000);

  const services = [
    { price_ugx: 15_000 },
    { price_ugx: 5_000 },
  ];
  assert.equal(servicesTotal(services), 20_000);
  assert.equal(jobTotal(services, 2_000), 22_000);

  // The split: whole percent, distinct people, exactly 100.
  assert.match(commissionProblem([])!, /who did the work/);
  assert.equal(commissionProblem([{ staff_id: "a", pct: 50 }, { staff_id: "b", pct: 50 }]), null);
  assert.match(commissionProblem([{ staff_id: "a", pct: 60 }, { staff_id: "b", pct: 30 }])!, /10% is unassigned/);
  assert.match(commissionProblem([{ staff_id: "a", pct: 60 }, { staff_id: "b", pct: 50 }])!, /10% too much/);
  assert.match(commissionProblem([{ staff_id: "a", pct: 70 }, { staff_id: "a", pct: 30 }])!, /two shares/);
  assert.match(commissionProblem([{ staff_id: "a", pct: 33.5 }, { staff_id: "b", pct: 66.5 }])!, /whole percent/);
  assert.match(commissionProblem([{ staff_id: "a", pct: 120 }, { staff_id: "b", pct: 0 }])!, /more than the whole job/);
  assert.equal(commissionSum([{ pct: 33 }, { pct: 33 }, { pct: 33 }]), 99);

  // Three people on 10 000 at 33/33/34: the last takes the remainder, to the shilling.
  const shares = payouts([{ staff_id: "a", pct: 33 }, { staff_id: "b", pct: 33 }, { staff_id: "c", pct: 34 }], 10_000);
  assert.deepEqual(shares.map((row) => row.amount_ugx), [3_300, 3_300, 3_400]);
  assert.equal(shares.reduce((sum, row) => sum + row.amount_ugx, 0), 10_000);
  const odd = payouts([{ staff_id: "a", pct: 33 }, { staff_id: "b", pct: 33 }, { staff_id: "c", pct: 34 }], 10_001);
  assert.equal(odd.reduce((sum, row) => sum + row.amount_ugx, 0), 10_001);

  assert.equal(bayColour("FREE", null), "green");
  assert.equal(bayColour("OCCUPIED", { status: "OPEN" }), "amber");
  assert.equal(bayColour("OCCUPIED", { status: "READY_TO_PAY" }), "red");
  assert.equal(bayColour("CLEANING", null), "grey");
  assert.equal(bayStatusForJob(null), "FREE");
  assert.equal(bayStatusForJob({ status: "PAID" }), "FREE");
  assert.equal(bayStatusForJob({ status: "OPEN" }), "OCCUPIED");

  const started = "2026-03-01T08:00:00.000Z";
  assert.equal(baySeconds(started, "2026-03-01T08:40:00.000Z"), 2_400);
  assert.equal(baySeconds(started, "2026-03-01T09:00:00.000Z", "2026-03-01T08:40:00.000Z"), 2_400);
  assert.equal(baySeconds(started, "2026-03-09T08:00:00.000Z"), BAY_LIMITS.maxJobHours * 3_600);

  assert.equal(cleanPlate("  ubg  123a "), "UBG 123A");
  assert.match(plateProblem("UB")!, /number plate/);
  assert.match(plateProblem("x".repeat(BAY_LIMITS.maxPlateLength + 1))!, /too long/);
  assert.equal(plateProblem("UBG 123A"), null);

  assert.match(
    closeProblem({ status: "PAID", services, split: [] })!,
    /already closed/,
  );
  assert.match(
    closeProblem({ status: "OPEN", services: [], split: [{ staff_id: "a", pct: 100 }] })!,
    /at least one service/,
  );
  assert.match(
    closeProblem({ status: "OPEN", services, split: [{ staff_id: "a", pct: 90 }] })!,
    /10% is unassigned/,
  );
  assert.equal(closeProblem({ status: "OPEN", services, split: [{ staff_id: "a", pct: 100 }] }), null);
});

test("the pump's litres, cash and dipstick are three different questions", async () => {
  const {
    PUMP_LIMITS,
    cashBand,
    dipstickBand,
    dipstickVariance,
    expectedCash,
    formatMeter,
    isLow,
    litresSold,
    meterProblem,
    readingProblem,
    readingSummary,
    round3,
    shiftKey,
    tankProblem,
    varianceUgx,
  } = await import("../lib/pumps/meter.ts");

  // 1 000.50 → 1 200.50 with 5 litres returned in a test can is 195 litres.
  assert.equal(litresSold({ openingMeter: 1_000.5, closingMeter: 1_200.5, testLitresReturned: 5 }), 195);
  assert.equal(litresSold({ openingMeter: 1_000.5, closingMeter: 1_200.5, testLitresReturned: 0 }), 200);
  assert.equal(expectedCash(195, 5_000), 975_000);
  assert.equal(varianceUgx(970_000, 975_000), -5_000);
  assert.equal(varianceUgx(975_000, 975_000), 0);
  assert.equal(round3(1_234.5678), 1_234.568);
  assert.equal(formatMeter(12_345.7), "12345.70");

  // The meter is continuous: the next shift opens where this one closed, and a
  // typed opening below it is a backwards meter.
  assert.equal(
    meterProblem({ openingMeter: 1_200.5, previousClosingMeter: 1_200.5, closingMeter: 1_400, hasApproval: false, allowedToOverride: false }),
    null,
  );
  assert.match(
    meterProblem({ openingMeter: 1_100, previousClosingMeter: 1_200.5, closingMeter: 1_400, hasApproval: false, allowedToOverride: false })!,
    /only a manager can type a different opening meter/i,
  );
  assert.equal(
    meterProblem({ openingMeter: 1_100, previousClosingMeter: 1_200.5, closingMeter: 1_400, hasApproval: true, allowedToOverride: false }),
    null,
  );
  assert.match(
    meterProblem({ openingMeter: 1_200.5, previousClosingMeter: 1_200.5, closingMeter: 1_100, hasApproval: true, allowedToOverride: true })!,
    /below the opening meter/,
  );
  assert.match(
    meterProblem({ openingMeter: PUMP_LIMITS.maxMeter + 1, previousClosingMeter: PUMP_LIMITS.maxMeter + 1, closingMeter: 0, hasApproval: true, allowedToOverride: true })!,
    /not a number a pump can show/,
  );

  assert.match(
    readingProblem({ openingMeter: 1_000, closingMeter: 1_100, testLitresReturned: 0, unitPriceUgx: 0, actualCashUgx: 0 })!,
    /litre price/,
  );
  assert.match(
    readingProblem({ openingMeter: 1_000, closingMeter: 1_100, testLitresReturned: 200, unitPriceUgx: 5_000, actualCashUgx: 0 })!,
    /returned/,
  );
  assert.equal(
    readingProblem({ openingMeter: 1_000, closingMeter: 1_100, testLitresReturned: 0, unitPriceUgx: 5_000, actualCashUgx: 480_000 }),
    null,
  );

  // The stick against the tank: sign matters, and it is read against throughput.
  assert.equal(dipstickVariance(7_805, 7_800), 5);
  assert.equal(dipstickVariance(7_795, 7_800), -5);
  assert.equal(dipstickBand(2, 4_000), "green");
  assert.equal(dipstickBand(-30, 4_000), "amber");
  assert.equal(dipstickBand(-100, 4_000), "red");
  assert.equal(dipstickBand(0, 0), "green");
  assert.equal(dipstickBand(1, 0), "red");

  // Cash: short is always red, a small over is fine, a big one is questioned.
  assert.equal(cashBand(-5_000, 975_000), "red");
  assert.equal(cashBand(0, 975_000), "green");
  assert.equal(cashBand(5_000, 975_000), "green");
  assert.equal(cashBand(50_000, 975_000), "amber");

  assert.match(
    tankProblem({ capacityLitres: 0, currentLitres: 0, lowLevelAlertLitres: 0, dipstickLastReading: null })!,
    /capacity/,
  );
  assert.match(
    tankProblem({ capacityLitres: 10_000, currentLitres: 12_000, lowLevelAlertLitres: 0, dipstickLastReading: null })!,
    /more than its capacity/,
  );
  assert.match(
    tankProblem({ capacityLitres: 10_000, currentLitres: 5_000, lowLevelAlertLitres: 10_000, dipstickLastReading: null })!,
    /below the tank's capacity/,
  );
  assert.match(
    tankProblem({ capacityLitres: 10_000, currentLitres: 5_000, lowLevelAlertLitres: 500, dipstickLastReading: 11_000 })!,
    /above the tank's capacity/,
  );
  assert.equal(
    tankProblem({ capacityLitres: 10_000, currentLitres: 5_000, lowLevelAlertLitres: 500, dipstickLastReading: 4_990 }),
    null,
  );
  assert.equal(isLow(500, 500), true);
  assert.equal(isLow(501, 500), false);
  assert.equal(shiftKey("2026-03-01T09:00:00.000Z"), "pump-2026-03-01");
  assert.equal(
    readingSummary({ litres_sold: 195, expected_cash_ugx: 975_000, variance_ugx: -5_000 }),
    "195.00 L · 975,000 UGX · -5000",
  );
});

/* --------------------------------------------------------------- the database */

type Ctx = {
  business_id: string;
  branch_id: string;
  staff: { id: string; full_name: string };
  role: "owner" | "cashier";
};

async function setup() {
  const { createBusiness } = await import("../lib/db/onboarding.ts");
  const { saveProduct } = await import("../lib/db/catalog.ts");
  const { getDb } = await import("../lib/db/index.ts");

  const signup = {
    profile: {
      name: "Speke Terrace",
      ownerName: "Moses Okello",
      category: "food_beverage" as const,
      district: "Kampala",
      phone: "0771234567",
      tin: null,
      logoEmoji: "🍽️",
      logoUrl: null,
    },
    branch: { name: "Kololo" },
    locale: "en" as const,
    collection: null,
    presets: { expiry: false, batches: false, variants: false, bulk_to_unit: false },
    features: {
      categoryId: "restaurant",
      enabledFeatures: [
        "order_slips",
        "recipe_bom",
        "service_bays",
        "pump_meters",
      ] as import("../lib/features/registry.ts").FeatureKey[],
    },
    stock: { mode: "catalog" as const },
    staff: [],
    deviceId: "dev_engines",
  };
  const { businessId, branchId, ownerRoleId } = await createBusiness(signup);
  const ctx: Ctx = {
    business_id: businessId,
    branch_id: branchId,
    staff: { id: ownerRoleId, full_name: "Moses Okello" },
    role: "owner",
  };

  const draftFor = (name: string, sku: string, price: number, baseUnit: "pcs" | "g" | "ml", opening: number, unitCost: number) => ({
    ctx,
    productId: null,
    draft: {
      name,
      sku,
      category_id: null,
      supplier_id: null,
      unit: baseUnit,
      track_stock: true,
      base_unit: baseUnit,
      reorder_level: 0,
      expiry_tracked: false,
      tax_rate: 0,
      vat_class: "standard" as const,
    },
    units: [
      {
        id: null as never,
        unit_name: baseUnit === "g" ? "Kilogram" : "Piece",
        base_unit_multiplier: baseUnit === "g" ? 1_000 : 1,
        retail_price: price,
        wholesale_price: null,
        wholesale_min_qty: null,
        barcode: null,
        is_default_sale_unit: true,
      } as never,
    ],
    opening: {
      quantity: opening,
      multiplier: 1,
      totalCost: opening * unitCost,
      expiryDate: null,
      batchNumber: null,
    },
  });

  const dish = await saveProduct(draftFor("Beef stew", "DISH-1", 8_000, "pcs", 0, 0));
  const beef = await saveProduct(draftFor("Beef", "RAW-BEEF", 12, "g", 10_000, 12));
  const salt = await saveProduct(draftFor("Salt", "RAW-SALT", 2, "ml", 10_000, 2));
  const wash = await saveProduct(draftFor("Full wash", "SRV-WASH", 15_000, "pcs", 0, 0));
  const petrol = await saveProduct(draftFor("Petrol", "FUEL-PMS", 5_000, "pcs", 0, 4_000));

  const db = getDb();
  const productOf = async (id: string) => {
    const row = await db.products.get(id);
    assert.ok(row);
    return row;
  };

  return {
    ctx,
    businessId,
    branchId,
    db,
    ownerId: ownerRoleId,
    dish: await productOf(dish.productId),
    beef: await productOf(beef.productId),
    salt: await productOf(salt.productId),
    wash: await productOf(wash.productId),
    petrol: await productOf(petrol.productId),
  };
}

test("a tab fires once, fires only the delta, and closes only when nothing is unsent", async () => {
  const world = await setup();
  const { ctx, db, branchId, beef } = world;
  const {
    PassError,
    activeStations,
    addTabLine,
    closeTab,
    fireTab,
    openTab,
    passBoard,
    saveStation,
    tabLines,
    viewTab,
  } = await import("../lib/db/order-slips.ts");

  const grill = await saveStation({ ctx, draft: { name: "Grill" } });
  const bar = await saveStation({ ctx, draft: { name: "Bar" } });
  assert.deepEqual((await activeStations(branchId)).map((row) => row.name), ["Grill", "Bar"]);

  const tab = await openTab({ ctx, code: "Table 4", seats: 4 });
  await assert.rejects(() => openTab({ ctx, code: "table 4" }), /already open/);

  const steak = await addTabLine({ ctx, tabId: tab.id, productId: beef.id, qty: 2, course: "MAIN" });
  const beer = await addTabLine({ ctx, tabId: tab.id, productId: beef.id, qty: 3, course: "DRINK", stationId: bar.id });
  assert.equal(steak.station_id, grill.id, "a product never fired goes to the first pass");
  assert.equal(beer.station_id, bar.id);

  const first = await fireTab({ ctx, tabId: tab.id });
  assert.equal(first.slips.length, 2);
  assert.equal(first.fired_items, 2);
  assert.deepEqual(first.slips.map((slip) => slip.order_number), ["0001", "0002"]);
  assert.deepEqual(first.slips.map((slip) => slip.station_name), ["Grill", "Bar"]);
  assert.equal((await passBoard(branchId)).length, 2);

  // Nothing new: a second fire is refused, not a duplicate slip.
  await assert.rejects(() => fireTab({ ctx, tabId: tab.id }), /Nothing new to send/);

  // Two more beers: the second fire carries the beers only, never the steak.
  await addTabLine({ ctx, tabId: tab.id, productId: beef.id, qty: 2, course: "DRINK", stationId: bar.id });
  const second = await fireTab({ ctx, tabId: tab.id });
  assert.equal(second.slips.length, 1);
  assert.equal(second.slips[0].station_name, "Bar");
  const items = await db.order_slip_items.where("slip_id").equals(second.slips[0].id).toArray();
  assert.deepEqual(items.map((item) => item.qty), [2]);
  assert.equal(items[0].course, "DRINK");

  // The lines know how much has been fired.
  const lines = await tabLines(tab.id);
  // The second round of beers merged into the unfired edge of the same line:
  // five ordered, five fired, none voided — and the fire sent only the two new.
  assert.deepEqual(lines.map((line) => [line.qty, line.sent_qty, line.void_qty]), [
    [2, 2, 0],
    [5, 5, 0],
  ]);

  // A fired line cannot be deleted; a void needs a manager when the cook has it.
  const view = await viewTab(tab.id);
  assert.notEqual(view, null);
  assert.equal(
    view!.total_ugx,
    view!.lines.reduce((sum, row) => sum + (row.qty - row.void_qty) * row.unit_price, 0),
  );
  assert.ok(view!.total_ugx > 0);
  assert.equal(view?.unsent, 0);

  // The table cannot close while the kitchen has not seen something new.
  await addTabLine({ ctx, tabId: tab.id, productId: beef.id, qty: 1, course: "MAIN" });
  await assert.rejects(() => closeTab({ ctx, tabId: tab.id }), /never saw/);
  await fireTab({ ctx, tabId: tab.id });
  const closed = await closeTab({ ctx, tabId: tab.id });
  assert.equal(closed.status, "CLOSED");

  // A station retired keeps every slip it was printed on.
  const { retireStation } = await import("../lib/db/order-slips.ts");
  const retired = await retireStation({ ctx, stationId: bar.id });
  assert.equal(retired.is_active, false);
  assert.equal((await passBoard(branchId)).filter((row) => row.slip.station_name === "Bar").length >= 1, true);

  // With every station retired the routing still remembers where the dish was
  // last cooked, and the engine refuses to fire to a station that is off rather
  // than writing a slip nobody is watching.
  await retireStation({ ctx, stationId: grill.id });
  const bare = await openTab({ ctx, code: "Takeaway 1", seats: 1 });
  const beans = await addTabLine({ ctx, tabId: bare.id, productId: beef.id, qty: 1 });
  assert.ok(beans.station_id, "the routing remembers where this dish was last cooked");
  await assert.rejects(() => fireTab({ ctx, tabId: bare.id }), /switched off/);
});

test("a void tells the station and keeps what the kitchen already cooked", async () => {
  const world = await setup();
  const { ctx, db, beef } = world;
  const { addTabLine, fireTab, openTab, saveStation, tabLines, voidTabLine } = await import("../lib/db/order-slips.ts");

  const grill = await saveStation({ ctx, draft: { name: "Grill" } });
  const tab = await openTab({ ctx, code: "Table 9", seats: 2 });
  await addTabLine({ ctx, tabId: tab.id, productId: beef.id, qty: 3, course: "MAIN", stationId: grill.id });
  await fireTab({ ctx, tabId: tab.id });

  // A reason is required, and a cashier alone cannot void a fired plate.
  const firedLine = (await tabLines(tab.id))[0];
  await assert.rejects(() => voidTabLine({ ctx, lineId: firedLine.id, reason: "" }), /why/i);
  const cashierCtx = { ...ctx, staff: { id: "usr_cash", full_name: "Ada" }, role: "cashier" as const };
  const line = (await tabLines(tab.id))[0];
  await assert.rejects(
    () => voidTabLine({ ctx: cashierCtx, lineId: line.id, reason: "sent by mistake" }),
    /manager/i,
  );

  // With a manager's approval, one of the three goes back — a VOIDED slip lands
  // on the grill so the ticket in the window is never quietly removed.
  const slip = await voidTabLine({
    ctx: cashierCtx,
    lineId: line.id,
    qty: 1,
    reason: "sent by mistake",
    approval: {
      permission: "sale.void",
      approved_by: world.ownerId,
      approved_by_name: "Moses Okello",
      session_id: null,
      at: new Date().toISOString(),
    },
  });
  assert.ok(slip);
  assert.equal(slip.status, "VOIDED");
  assert.equal(slip.station_name, "Grill");
  const after = (await tabLines(tab.id))[0];
  assert.deepEqual([after.qty, after.sent_qty, after.void_qty], [3, 3, 1]);
  const voidItem = await db.order_slip_items.where("slip_id").equals(slip.id).first();
  assert.equal(voidItem?.qty, 1);
  assert.equal(voidItem?.void_reason, "sent by mistake");

  // Voiding more than the kitchen holds is refused.
  await assert.rejects(
    () => voidTabLine({ ctx, lineId: line.id, qty: 5, reason: "oops that is too many" }),
    /Only 2 of that item/,
  );
  // A voided line can be re-fired? No: its remaining live quantity stays 2, and
  // the delta already counted the void, so a fire is empty.
  const again = await import("../lib/db/order-slips.ts");
  await assert.rejects(() => again.fireTab({ ctx, tabId: tab.id }), /Nothing new to send/);
});

test("a sale deducts the recipe's raw materials and never blocks on an empty pantry", async () => {
  const world = await setup();
  const { ctx, db, branchId, dish, beef, salt } = world;
  const { RecipeError, listRecipes, pantryWatch, runBatchPrep, saveRecipe, viewRecipe } = await import("../lib/db/recipes.ts");
  const { deductRecipesForSale } = await import("../lib/db/recipes.ts");

  const recipe = await saveRecipe({
    ctx,
    draft: {
      output_product_id: dish.id,
      yield_qty: 10,
      yield_unit: "plate",
      prep_cost_estimate_ugx: 0,
      is_active: true,
      ingredients: [
        { raw_product_id: beef.id, qty_required: 0.25, unit: "kg", unit_multiplier: 1_000, waste_factor_pct: 10 },
        { raw_product_id: salt.id, qty_required: 150, unit: "ml", unit_multiplier: 1, waste_factor_pct: 0 },
      ],
    },
  });
  assert.equal(recipe.yield_qty, 10);
  // One live recipe per dish.
  await assert.rejects(
    () =>
      saveRecipe({
        ctx,
        draft: {
          output_product_id: dish.id,
          yield_qty: 4,
          yield_unit: "plate",
          prep_cost_estimate_ugx: 0,
          is_active: true,
          ingredients: [{ raw_product_id: beef.id, qty_required: 1, unit: "kg", unit_multiplier: 1_000, waste_factor_pct: 0 }],
        },
      }),
    /already has a recipe/,
  );

  const view = await viewRecipe(recipe.id);
  assert.ok(view);
  // 27.5 g of beef at 12 and 15 ml of salt at 2 is 360 a plate, 3 600 a pot.
  assert.equal(view.cost.cost_ugx, 360);
  assert.equal(view.cost.batch_cost_ugx, 3_600);

  const levelOf = async (productId: string) => {
    const row = await db.stock_levels.where("[branch_id+product_id]").equals([branchId, productId]).first();
    return row?.quantity ?? 0;
  };

  // Four plates: 110 g of beef, 60 ml of salt, off the shelf in one sale's act.
  const saleItems = [
    {
      id: "sit_1",
      sale_id: "sale_1",
      business_id: ctx.business_id,
      product_id: dish.id,
      product_name: dish.name,
      quantity: 4,
      unit_id: null,
      unit_name: null,
      base_unit_multiplier: 1,
      base_qty: 4,
      unit_price: 8_000,
      unit_cost: 0,
      discount: 0,
      line_total: 32_000,
      is_voided: false,
      sync_status: "pending" as const,
      version: 1,
      created_at: "",
      updated_at: "",
      deleted_at: null,
      last_device_id: null,
    },
  ];

  const deduction = await deductRecipesForSale({
    ctx,
    items: saleItems as never,
    receiptNo: "R-0001",
    at: new Date().toISOString(),
    saleId: "sale_1",
  });
  assert.deepEqual(
    deduction.lines
      .map((line) => [line.product_name, line.quantity, line.quantity_after])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    [
      ["Beef", -110, 9_890],
      ["Salt", -60, 9_940],
    ],
  );
  assert.equal(deduction.pantry.length, 0);
  assert.equal(await levelOf(beef.id), 9_890);

  // The pantry runs out: the sale still goes through and the raw goes negative.
  await db.stock_levels
    .where("[branch_id+product_id]")
    .equals([branchId, beef.id])
    .modify({ quantity: 50 });
  const short = await deductRecipesForSale({
    ctx,
    items: saleItems as never,
    receiptNo: "R-0002",
    at: new Date().toISOString(),
    saleId: "sale_2",
  });
  assert.equal(short.pantry.length, 1);
  assert.equal(short.pantry[0].quantity_after, -60);
  assert.equal(await levelOf(beef.id), -60);

  // Check Pantry is the closing-review list, and it names the raw material.
  const pantry = await pantryWatch(branchId);
  assert.deepEqual(pantry.map((row) => [row.product_name, row.quantity]), [["Beef", -60]]);

  // A batch prep puts the pot on the shelf and fills the pantry back up.
  const before = await levelOf(dish.id);
  const batch = await runBatchPrep({ ctx, recipeId: recipe.id, runs: 2 });
  assert.equal(batch.units_added, 20);
  assert.equal(await levelOf(dish.id), before + 20);
  const beefRow = batch.raws_used.find((row) => row.product_id === beef.id);
  assert.equal(beefRow?.quantity, -550);
  // The finished units are costed from what the raw materials cost.
  const dishLevel = await db.stock_levels.where("[branch_id+product_id]").equals([branchId, dish.id]).first();
  assert.ok(dishLevel && dishLevel.avg_cost_per_base_unit > 0);

  // A recipe cannot be made of the dish it produces, and cannot be empty.
  await assert.rejects(
    () =>
      saveRecipe({
        ctx,
        recipeId: recipe.id,
        draft: {
          output_product_id: dish.id,
          yield_qty: 10,
          yield_unit: "plate",
          prep_cost_estimate_ugx: 0,
          is_active: true,
          ingredients: [{ raw_product_id: dish.id, qty_required: 1, unit: "pcs", unit_multiplier: 1, waste_factor_pct: 0 }],
        },
      }),
    RecipeError,
  );
  assert.equal((await listRecipes(branchId)).length, 1);
});

test("a bay job prices by size, refuses a split that is not 100, and pays it to the shilling", async () => {
  const world = await setup();
  const { ctx, db, branchId, wash, ownerId } = world;
  const {
    BayError,
    bayBoard,
    closeBayJob,
    listJobs,
    openBayJob,
    payBayJob,
    saveBay,
    saveTariff,
    setBayCleaning,
    setJobSplit,
    pendingCommissions,
    payCommission,
  } = await import("../lib/db/bays.ts");

  const bay = await saveBay({ ctx, draft: { name: "Bay 1", bay_type: "WASH" } });
  await saveTariff({
    ctx,
    draft: { product_id: wash.id, prices: { BODA: 5_000, SEDAN: 10_000, SUV: 15_000, TRUCK: 25_000 } },
  });

  await assert.rejects(
    () => openBayJob({ ctx, bayId: bay.id, plate: "UB", vehicleType: "SEDAN", serviceProductIds: [wash.id] }),
    /number plate/,
  );

  const job = await openBayJob({
    ctx,
    bayId: bay.id,
    plate: "ubg 123a",
    vehicleType: "SUV",
    serviceProductIds: [wash.id],
    bayFeeUgx: 2_000,
  });
  assert.equal(job.vehicle_plate, "UBG 123A");
  assert.deepEqual(job.services, [{ product_id: wash.id, product_name: "Full wash", price_ugx: 15_000 }]);
  assert.equal((await bayBoard(branchId))[0].bay.status, "OCCUPIED");
  assert.equal((await bayBoard(branchId))[0].job?.id, job.id);
  // One live vehicle per bay.
  await assert.rejects(
    () => openBayJob({ ctx, bayId: bay.id, plate: "UBH 999B", vehicleType: "BODA", serviceProductIds: [wash.id] }),
    /already has a vehicle/,
  );

  // The split has to total exactly 100 before the job can close.
  await setJobSplit({ ctx, jobId: job.id, split: [{ staff_id: ownerId, staff_name: "Moses Okello", pct: 90 }] });
  await assert.rejects(() => closeBayJob({ ctx, jobId: job.id }), /10% is unassigned/);
  await setJobSplit({
    ctx,
    jobId: job.id,
    split: [
      { staff_id: ownerId, staff_name: "Moses Okello", pct: 60 },
      { staff_id: "usr_helper", staff_name: "Jonan", pct: 40 },
    ],
  });
  const closed = await closeBayJob({ ctx, jobId: job.id });
  assert.equal(closed.job.status, "READY_TO_PAY");
  // 17 000 shared 60/40 is 10 200 and 6 800, and it adds up to the job.
  assert.deepEqual(closed.commissions.map((row) => row.amount_ugx), [10_200, 6_800]);
  assert.equal(closed.commissions.reduce((sum, row) => sum + row.amount_ugx, 0), 17_000);
  assert.equal(closed.commissions.every((row) => row.status === "pending"), true);
  assert.equal((await bayBoard(branchId))[0].bay.status, "OCCUPIED");

  // Paying frees the bay; the commission rows stand and can be marked paid once.
  const paid = await payBayJob({ ctx, jobId: job.id });
  assert.equal(paid.status, "PAID");
  assert.equal((await bayBoard(branchId))[0].bay.status, "FREE");
  const commissions = await pendingCommissions(branchId);
  assert.equal(commissions.length, 2);
  const marked = await payCommission({ ctx, commissionId: commissions[0].id });
  assert.equal(marked.status, "paid");
  await assert.rejects(() => payCommission({ ctx, commissionId: commissions[0].id }), /already paid/);

  // Cleaning is a state, not a job, and a vehicle blocks it.
  const clean = await setBayCleaning({ ctx, bayId: bay.id, cleaning: true });
  assert.equal(clean.status, "CLEANING");
  assert.equal((await setBayCleaning({ ctx, bayId: bay.id, cleaning: false })).status, "FREE");
  assert.equal((await listJobs(branchId, 5))[0].status, "PAID");
  assert.equal((await db.bay_jobs.count()), 1);

  // A bay with a vehicle in it cannot be retired, and a job cannot close twice.
  await openBayJob({ ctx, bayId: bay.id, plate: "UBG 123A", vehicleType: "BODA", serviceProductIds: [wash.id] });
  const { retireBay } = await import("../lib/db/bays.ts");
  await assert.rejects(() => retireBay({ ctx, bayId: bay.id }), /vehicle is in that bay/);
  await assert.rejects(() => closeBayJob({ ctx, jobId: job.id }), BayError);
});

test("a pump shift opens on the last closing meter and moves the tank by its litres", async () => {
  const world = await setup();
  const { ctx, db, branchId, petrol } = world;
  const {
    PumpError,
    listTanks,
    nozzleViews,
    recordDipstick,
    saveNozzle,
    savePumpReading,
    saveTank,
    shiftReadings,
  } = await import("../lib/db/pumps.ts");

  const tank = await saveTank({
    ctx,
    draft: {
      name: "PMS 1",
      product_id: petrol.id,
      capacity_litres: 10_000,
      current_litres: 8_000,
      low_level_alert_litres: 1_000,
    },
  });
  const nozzle = await saveNozzle({ ctx, draft: { tank_id: tank.id, nozzle_code: "N1", last_closing_meter: 1_000.5 } });

  const views = await nozzleViews(branchId);
  assert.equal(views.length, 1);
  assert.equal(views[0].opening_meter, 1_000.5);
  assert.equal(views[0].unit_price_ugx, 5_000, "the litre price is the fuel's shelf price");

  // 195 litres, 975 000 expected, 970 000 handed in: 5 000 short.
  const reading = await savePumpReading({
    ctx,
    nozzleId: nozzle.id,
    closingMeter: 1_200.5,
    testLitresReturned: 5,
    actualCashUgx: 970_000,
    shiftId: "shift-mon",
  });
  assert.equal(reading.litres_sold, 195);
  assert.equal(reading.expected_cash_ugx, 975_000);
  assert.equal(reading.variance_ugx, -5_000);
  assert.equal(reading.opening_meter, 1_000.5);
  assert.equal(reading.solved_by_name, "Moses Okello");

  // The tank came down by exactly the litres, and the nozzle closes where it closed.
  assert.equal((await listTanks(branchId))[0].current_litres, 7_805);
  const after = await nozzleViews(branchId);
  assert.equal(after[0].opening_meter, 1_200.5);
  assert.equal(after[0].last_reading?.id, reading.id);

  // A typed opening meter needs a manager; a cashier cannot rewrite the boundary.
  const cashierCtx = { ...ctx, staff: { id: "usr_cash", full_name: "Ada" }, role: "cashier" as const };
  await assert.rejects(
    () =>
      savePumpReading({
        ctx: cashierCtx,
        nozzleId: nozzle.id,
        openingMeter: 1_150,
        closingMeter: 1_300,
        actualCashUgx: 750_000,
        shiftId: "shift-tue",
      }),
    /only a manager can type a different opening meter/i,
  );
  // The same typed opening with an approval goes through — and is recorded.
  const approved = await savePumpReading({
    ctx: cashierCtx,
    nozzleId: nozzle.id,
    openingMeter: 1_150,
    closingMeter: 1_300,
    actualCashUgx: 750_000,
    shiftId: "shift-tue",
    approval: {
      permission: "stock.adjust",
      approved_by: world.ownerId,
      approved_by_name: "Moses Okello",
      session_id: null,
      at: new Date().toISOString(),
    },
  });
  assert.equal(approved.litres_sold, 150);
  assert.equal(approved.solved_by_name, "Moses Okello");
  assert.equal((await listTanks(branchId))[0].current_litres, 7_655);

  // A backwards meter is refused outright, approval or not.
  await assert.rejects(
    () => savePumpReading({ ctx, nozzleId: nozzle.id, closingMeter: 1_200, actualCashUgx: 0, shiftId: "shift-wed" }),
    PumpError,
  );

  // The dipstick is recorded beside the book value, never over it.
  const stick = await recordDipstick({ ctx, tankId: tank.id, readingLitres: 7_600 });
  assert.equal(stick.variance_litres, -55);
  const stored = (await listTanks(branchId))[0];
  assert.equal(stored.current_litres, 7_655, "the stick does not rewrite the meters");
  assert.equal(stored.dipstick_last_reading, 7_600);
  assert.ok(stored.dipstick_at);

  // The sign-off log keeps both shifts, newest first.
  const log = await shiftReadings(branchId);
  assert.equal(log.length, 2);
  assert.equal(log[0].nozzle_code, "N1");
  assert.equal((await db.pump_shift_readings.count()), 2);

  // The same nozzle cannot be signed off twice for one shift.
  await assert.rejects(
    () =>
      savePumpReading({
        ctx,
        nozzleId: nozzle.id,
        closingMeter: 1_400,
        actualCashUgx: 500_000,
        shiftId: "shift-mon",
      }),
    /already has a sign-off for shift shift-mon/,
  );
});
