/**
 * Metered services — a page and a minute.
 *
 * Two very different counters share one price-list shape, and the tests below
 * pin the parts a shop actually argues about:
 *
 *   · **the page**: which quantity break applies, what colour and A3 do to it,
 *     when the floor lifts the job, which way the rounding step goes, and how
 *     many sheets a double-sided run eats off the ream;
 *   · **the minute**: elapsed time is derived from the timestamps on the row,
 *     so a pause is subtracted and a closed tab never loses or invents a minute.
 *
 * The arithmetic is pinned first without a browser; then the write path runs on
 * a fake IndexedDB: a price list, a print job that deducts paper, a station that
 * is paused and stopped, and a bill that settles it (and a void that hands it
 * back unpaid).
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

test("print arithmetic: the break, the modifiers, the floor and the rounding", async () => {
  const {
    METERED_LIMITS,
    ROUNDING_STEPS,
    consumablesFor,
    jobSummary,
    modifiedRate,
    priceMetered,
    roundUpTo,
    serviceProblem,
    sheetsFor,
    unitRateFor,
  } = await import("../lib/metered/pricing.ts");

  const service = {
    base_rate_ugx: 200,
    min_charge_ugx: 500,
    rounding_step: 100,
    tiers: [
      { min_qty: 100, unit_rate_ugx: 120 },
      { min_qty: 20, unit_rate_ugx: 170 },
    ],
    colour_uplift_pct: 100,
    a3_uplift_pct: 50,
    consumable_links: [{ product_id: "prd_paper", qty_per_unit: 1 }],
  };

  // The ladder is chosen by the page count, and the highest reachable break
  // wins no matter what order the manager typed the breaks in.
  assert.deepEqual(unitRateFor(service, 1), { rateUgx: 200, tierIndex: 0 });
  assert.deepEqual(unitRateFor(service, 19), { rateUgx: 200, tierIndex: 0 });
  assert.deepEqual(unitRateFor(service, 20), { rateUgx: 170, tierIndex: 1 });
  assert.deepEqual(unitRateFor(service, 99), { rateUgx: 170, tierIndex: 1 });
  assert.deepEqual(unitRateFor(service, 100), { rateUgx: 120, tierIndex: 2 });

  // Colour then A3, both as percentages of the tier rate — 200 → 400 → 600.
  assert.equal(modifiedRate(service, 200, { colour: false, paper: "A4" }), 200);
  assert.equal(modifiedRate(service, 200, { colour: true, paper: "A4" }), 400);
  assert.equal(modifiedRate(service, 200, { colour: true, paper: "A3" }), 600);
  assert.equal(modifiedRate(service, 200, { colour: false, paper: "A3" }), 300);

  // Rounding is always up, and never by a step the shop cannot make change for.
  assert.deepEqual([...ROUNDING_STEPS], [1, 50, 100, 200, 500, 1_000]);
  assert.equal(roundUpTo(501, 100), 600);
  assert.equal(roundUpTo(500, 100), 500);
  assert.equal(roundUpTo(0, 100), 0);

  // 3 B&W A4 pages: 600 gross, above the 500 floor, already on a 100 step.
  const small = priceMetered(service, { pages: 3, colour: false, duplex: false, paper: "A4" });
  assert.equal(small.unitRateUgx, 200);
  assert.equal(small.grossUgx, 600);
  assert.equal(small.floorApplied, false);
  assert.equal(small.totalUgx, 600);
  assert.equal(small.sheets, 3);

  // 1 page is 200, lifted by the 500 floor, then left on the 100 step: 500.
  const floored = priceMetered(service, { pages: 1, colour: false, duplex: false, paper: "A4" });
  assert.equal(floored.floorApplied, true);
  assert.equal(floored.totalUgx, 500);

  // 10 colour pages at the base rate: 10 × 400 = 4 000, no floor, no rounding.
  const colour = priceMetered(service, { pages: 10, colour: true, duplex: false, paper: "A4" });
  assert.equal(colour.grossUgx, 4_000);
  assert.equal(colour.totalUgx, 4_000);

  // 25 colour pages falls to the 20-page break: 25 × 340 = 8 500.
  const bulk = priceMetered(service, { pages: 25, colour: true, duplex: false, paper: "A4" });
  assert.equal(bulk.unitRateUgx, 340);
  assert.equal(bulk.tierIndex, 1);
  assert.equal(bulk.totalUgx, 8_500);

  // A page count above the cap is a typo, not a print run.
  const silly = priceMetered(service, { pages: 999_999, colour: false, duplex: false, paper: "A4" });
  assert.equal(silly.pages, METERED_LIMITS.maxPages);

  // Sheets are physical: double-sided halves the ream's loss, rounded up.
  assert.equal(sheetsFor(1, true), 1);
  assert.equal(sheetsFor(3, true), 2);
  assert.equal(sheetsFor(10, false), 10);
  assert.equal(sheetsFor(0, false), 0);

  // Consumables are counted per sheet and grouped by product, and a fractional
  // rule (one staple per 2 booklets) rounds up to a whole unit.
  assert.deepEqual(consumablesFor([{ product_id: "a", qty_per_unit: 1 }], 7), [
    { product_id: "a", quantity: 7 },
  ]);
  assert.deepEqual(
    consumablesFor(
      [
        { product_id: "a", qty_per_unit: 1 },
        { product_id: "a", qty_per_unit: 0.5 },
        { product_id: "b", qty_per_unit: 0.5 },
      ],
      5,
    ),
    [
      { product_id: "a", quantity: 8 },
      { product_id: "b", quantity: 3 },
    ],
  );

  // A job says what it was, in the customer's words.
  assert.equal(
    jobSummary({ pages: 3, colour: true, duplex: true, paper: "A4" }, { pages: 3, sheets: 2 }),
    "3 pages · 2 sheets · colour · A4 · double-sided",
  );

  // The form refuses a price list that cannot be billed.
  assert.match(serviceProblem({ name: "", product_id: "p", billing_mode: "PER_UNIT_TIERED", base_rate_ugx: 200, min_charge_ugx: 0, rounding_step: 100, tiers: [], rate_per_minute_ugx: 0, consumable_links: [] })!, /name/i);
  assert.match(serviceProblem({ name: "Copy", product_id: "", billing_mode: "PER_UNIT_TIERED", base_rate_ugx: 200, min_charge_ugx: 0, rounding_step: 100, tiers: [], rate_per_minute_ugx: 0, consumable_links: [] })!, /product/i);
  assert.match(serviceProblem({ name: "Copy", product_id: "p", billing_mode: "PER_MINUTE", base_rate_ugx: 0, min_charge_ugx: 0, rounding_step: 100, tiers: [], rate_per_minute_ugx: 0, consumable_links: [] })!, /minute/i);
  assert.match(serviceProblem({ name: "Copy", product_id: "p", billing_mode: "PER_UNIT_TIERED", base_rate_ugx: 200, min_charge_ugx: 0, rounding_step: 100, tiers: [{ min_qty: 0, unit_rate_ugx: 100 }], rate_per_minute_ugx: 0, consumable_links: [] })!, /tier|break/i);
  assert.equal(
    serviceProblem({ name: "Copy", product_id: "p", billing_mode: "PER_UNIT_TIERED", base_rate_ugx: 200, min_charge_ugx: 500, rounding_step: 100, tiers: [{ min_qty: 20, unit_rate_ugx: 170 }], rate_per_minute_ugx: 0, consumable_links: [] }),
    null,
  );
});

test("the clock is derived from timestamps, never from a tick", async () => {
  const {
    SESSION_LIMITS,
    billableMinutes,
    billProblem,
    cleanStationName,
    elapsedSeconds,
    formatElapsed,
    isLive,
    isWaitingForBill,
    sessionCharge,
    startProblem,
  } = await import("../lib/metered/session.ts");

  const t0 = "2026-03-01T09:00:00.000Z";
  const running = {
    started_at: t0,
    paused_at: null,
    total_paused_sec: 0,
    status: "RUNNING" as const,
    stopped_at: null,
    rate_per_minute_ugx: 1_000,
    min_charge_ugx: 500,
    rounding_step: 100,
  };

  // Ten minutes after the start, ten minutes are on the clock — no counter, no
  // interval, just subtraction.
  assert.equal(elapsedSeconds(running, "2026-03-01T09:10:00.000Z"), 600);
  // A pause stops the clock: the end becomes `paused_at`, not now.
  const paused = { ...running, status: "PAUSED" as const, paused_at: "2026-03-01T09:10:00.000Z" };
  assert.equal(elapsedSeconds(paused, "2026-03-01T11:00:00.000Z"), 600);
  // A stopped session stops at `stopped_at`, whatever else happens later.
  const stopped = { ...running, status: "STOPPED_UNPAID" as const, stopped_at: "2026-03-01T09:15:00.000Z" };
  assert.equal(elapsedSeconds(stopped, "2026-03-01T23:00:00.000Z"), 900);
  // Accumulated pauses are subtracted from the wall clock.
  const pausedTwice = { ...stopped, total_paused_sec: 120 };
  assert.equal(elapsedSeconds(pausedTwice, t0), 780);
  // Never negative, and never a week because a tab was left open.
  assert.equal(elapsedSeconds({ ...running, started_at: "2026-03-01T10:00:00.000Z" }, t0), 0);
  assert.equal(
    elapsedSeconds(running, "2026-03-20T09:00:00.000Z"),
    SESSION_LIMITS.maxSessionHours * 3600,
  );

  // Every started minute is a minute; a session always bills at least one.
  assert.equal(billableMinutes(0), 1);
  assert.equal(billableMinutes(60), 1);
  assert.equal(billableMinutes(61), 2);
  assert.equal(billableMinutes(600), 10);

  // 10 minutes at 1 000 is 10 000. A 3-minute session is 3 000. The floor only
  // bites below 500, and the rounding step lifts 1 050 to 1 100.
  assert.deepEqual(sessionCharge(running, "2026-03-01T09:10:00.000Z"), {
    seconds: 600,
    minutes: 10,
    chargeUgx: 10_000,
  });
  assert.equal(sessionCharge(running, "2026-03-01T09:03:00.000Z").chargeUgx, 3_000);
  // 3 minutes at 350 is 1 050, and the 100 step lifts it to 1 100 — never down.
  assert.equal(
    sessionCharge({ ...running, rate_per_minute_ugx: 350, min_charge_ugx: 0 }, "2026-03-01T09:03:00.000Z").chargeUgx,
    1_100,
  );
  // 3 minutes at 50 is 150, and the shop's 500 minimum is what the customer owes.
  assert.equal(
    sessionCharge({ ...running, rate_per_minute_ugx: 50, min_charge_ugx: 500 }, "2026-03-01T09:03:00.000Z").chargeUgx,
    500,
  );

  // The board's clock is zero-padded, and hours only appear when they exist.
  assert.equal(formatElapsed(65), "01:05");
  assert.equal(formatElapsed(3_665), "01:01:05");

  assert.equal(isLive({ status: "RUNNING" }), true);
  assert.equal(isLive({ status: "PAUSED" }), true);
  assert.equal(isLive({ status: "STOPPED_UNPAID" }), false);
  assert.equal(isWaitingForBill({ status: "STOPPED_UNPAID" }), true);

  // A station name is short enough to shout across the room.
  assert.equal(cleanStationName("  PC   3 "), "PC 3");
  assert.throws(() => cleanStationName("   "), /Name the station/);
  assert.throws(() => cleanStationName("x".repeat(SESSION_LIMITS.maxStationLength + 1)), /too long/);

  // Two people cannot share one machine.
  assert.equal(
    startProblem({ stationName: "PC 3", ratePerMinuteUgx: 1_000, liveStations: ["pc 3"] }),
    "PC 3 already has someone on it — pause or stop that session first.",
  );
  assert.equal(startProblem({ stationName: "PC 4", ratePerMinuteUgx: 1_000, liveStations: ["pc 3"] }), null);
  assert.match(startProblem({ stationName: "PC 4", ratePerMinuteUgx: 0, liveStations: [] })!, /needs a price/);

  // Only a stopped session with something owed can be billed.
  assert.match(billProblem({ status: "RUNNING", total_ugx: 0 })!, /Stop the session/);
  assert.match(billProblem({ status: "PAID", total_ugx: 1_000 })!, /already on a bill/);
  assert.match(billProblem({ status: "STOPPED_UNPAID", total_ugx: 0 })!, /nothing to charge/);
  assert.equal(billProblem({ status: "STOPPED_UNPAID", total_ugx: 1_000 }), null);
});

test("the cart keeps a job as its own line, priced once", async () => {
  const { addJobToCart, stepLine } = await import("../lib/pos/cart.ts");

  const product = {
    id: "prd_copy",
    name: "Photocopy — A4",
    sell_price: 200,
    cost_price: 0,
    track_stock: false,
    base_stock: 0,
    units: [],
    sell_unit: null,
  } as never;

  // Two identical jobs are two lines: the second run is priced on its own, so it
  // may fall in a different break.
  let lines = addJobToCart({
    lines: [] as never[],
    product,
    unit: null,
    unitPrice: 4_000,
    note: "10 pages · colour · A4",
    consumables: [{ product, quantity: 10 }],
    sessionId: null,
  } as never);
  lines = addJobToCart({
    lines,
    product,
    unit: null,
    unitPrice: 8_500,
    note: "25 pages · colour · A4",
    consumables: [],
    sessionId: null,
  } as never);
  assert.equal(lines.length, 2);
  assert.notEqual(lines[0].key, lines[1].key);
  assert.equal(lines[0].job?.note, "10 pages · colour · A4");
  assert.equal(lines[1].unitPrice, 8_500);

  // Plus does nothing on a job (that would charge a second run at the first
  // run's price); minus removes it.
  const bumped = stepLine(lines, lines[0].key, 1);
  assert.equal(bumped[0].quantity, 1);
  const removed = stepLine(lines, lines[0].key, -1);
  assert.equal(removed.length, 1);
});

test("a print job deducts paper and a session settles on the bill", async () => {
  const { createBusiness } = await import("../lib/db/onboarding.ts");
  const { saveProduct } = await import("../lib/db/catalog.ts");
  const { getDb } = await import("../lib/db/index.ts");
  const { completeSale, voidSale, PosError } = await import("../lib/db/pos.ts");
  const {
    MeteredError,
    activeMeteredServices,
    pauseTimedSession,
    resumeTimedSession,
    saveMeteredService,
    startTimedSession,
    stopTimedSession,
  } = await import("../lib/db/metered.ts");
  const { priceMetered } = await import("../lib/metered/pricing.ts");

  const signup = {
    profile: {
      name: "Kikuubo Stationers",
      ownerName: "Sarah Nakato",
      category: "retail" as const,
      district: "Kampala",
      phone: "0771234567",
      tin: null,
      logoEmoji: "🖨️",
      logoUrl: null,
    },
    branch: { name: "Kikuubo counter" },
    locale: "en" as const,
    collection: null,
    presets: { expiry: false, batches: false, variants: false, bulk_to_unit: false },
    features: {
      categoryId: "stationery_printing",
      enabledFeatures: ["metered_services", "barcode_scanning"] as import("../lib/features/registry.ts").FeatureKey[],
    },
    stock: { mode: "catalog" as const },
    staff: [],
    deviceId: "dev_metered",
  };
  const { businessId, branchId, ownerRoleId } = await createBusiness(signup);
  const db = getDb();
  const ctx = {
    business_id: businessId,
    branch_id: branchId,
    staff: { id: ownerRoleId, full_name: "Sarah Nakato" },
    role: "owner" as const,
  };

  const draftFor = (name: string, sku: string, track_stock: boolean, price: number) => ({
    ctx,
    productId: null,
    draft: {
      name,
      sku,
      category_id: null,
      supplier_id: null,
      unit: "pcs" as const,
      track_stock,
      base_unit: "pcs" as const,
      reorder_level: 0,
      expiry_tracked: false,
      tax_rate: 0,
      vat_class: "standard" as const,
    },
    units: [
      {
        id: null as never,
        unit_name: "Piece",
        base_unit_multiplier: 1,
        retail_price: price,
        wholesale_price: null,
        wholesale_min_qty: null,
        barcode: null,
        is_default_sale_unit: true,
      } as never,
    ],
    opening: {
      quantity: track_stock ? 1_000 : 0,
      multiplier: 1,
      totalCost: track_stock ? 1_000 * 30 : 0,
      expiryDate: null,
      batchNumber: null,
    },
  });

  const copySaved = await saveProduct(draftFor("Photocopy — A4", "COPY-A4", false, 200));
  const pcSaved = await saveProduct(draftFor("Cyber — PC", "CYBER-PC", false, 1_000));
  const paperSaved = await saveProduct(draftFor("A4 paper (sheet)", "PAPER-A4", true, 100));
  const copy = await db.products.get(copySaved.productId);
  const pc = await db.products.get(pcSaved.productId);
  const paper = await db.products.get(paperSaved.productId);
  assert.ok(copy && pc && paper);
  assert.equal(copy.track_stock, false);
  assert.equal(paper.track_stock, true);

  // A price list per page, with one sheet of paper and a colour uplift.
  const pageList = await saveMeteredService({
    ctx,
    draft: {
      name: "Photocopy A4",
      product_id: copy.id,
      billing_mode: "PER_UNIT_TIERED",
      base_rate_ugx: 200,
      min_charge_ugx: 500,
      rounding_step: 100,
      tiers: [{ min_qty: 20, unit_rate_ugx: 170 }],
      colour_uplift_pct: 100,
      a3_uplift_pct: 50,
      rate_per_minute_ugx: 0,
      consumable_links: [{ product_id: paper.id, qty_per_unit: 1 }],
      is_active: true,
    },
  });
  assert.equal(pageList.is_active, true);

  // A price list per minute, with the floor and the step frozen onto a session.
  const timeList = await saveMeteredService({
    ctx,
    draft: {
      name: "Cyber café",
      product_id: pc.id,
      billing_mode: "PER_MINUTE",
      base_rate_ugx: 0,
      min_charge_ugx: 500,
      rounding_step: 100,
      tiers: [],
      colour_uplift_pct: 0,
      a3_uplift_pct: 0,
      rate_per_minute_ugx: 1_000,
      consumable_links: [],
      is_active: true,
    },
  });
  const live = await activeMeteredServices(branchId);
  assert.equal(live.length, 2);

  // A metered product must be a service: a stock-tracked one is refused.
  await assert.rejects(
    saveMeteredService({
      ctx,
      draft: {
        name: "Paper per sheet",
        product_id: paper.id,
        billing_mode: "PER_UNIT_TIERED",
        base_rate_ugx: 100,
        min_charge_ugx: 0,
        rounding_step: 1,
        tiers: [],
        colour_uplift_pct: 0,
        a3_uplift_pct: 0,
        rate_per_minute_ugx: 0,
        consumable_links: [],
        is_active: true,
      },
    }),
    (error: unknown) => error instanceof MeteredError && /tracks stock/.test(error.message),
  );

  /* ------------------------------------------------------------ the page */

  const job = priceMetered(pageList, { pages: 12, colour: false, duplex: true, paper: "A4" });
  assert.equal(job.totalUgx, 2_400, "12 B&W pages at the base rate, no floor, no rounding");
  assert.equal(job.sheets, 6);
  const paperBefore = (await db.stock_levels.where("[branch_id+product_id]").equals([branchId, paper.id]).first())!.quantity;

  const printed = await completeSale({
    ctx,
    lines: [
      {
        product: copy,
        quantity: 1,
        unit: null,
        unitPrice: job.totalUgx,
        meteredNote: "12 pages · 6 sheets · B&W · A4 · double-sided",
        consumables: [{ product: paper, quantity: job.sheets }],
      },
    ],
    tenders: [{ method: "cash", amount: job.totalUgx }],
  });
  assert.equal(printed.total, job.totalUgx);
  assert.equal(printed.items[0].metered_note, "12 pages · 6 sheets · B&W · A4 · double-sided");

  // The ream is lighter by the sheets printed, not by the pages billed.
  const paperAfter = (await db.stock_levels.where("[branch_id+product_id]").equals([branchId, paper.id]).first())!.quantity;
  assert.equal(paperAfter, paperBefore - 6);
  const paperMove = await db.stock_movements
    .where("reference_id")
    .equals(printed.sale.id)
    .filter((row) => row.product_id === paper.id)
    .first();
  assert.ok(paperMove);
  assert.equal(paperMove!.quantity, -6);
  assert.match(paperMove!.note!, /12 pages/);

  // A job that needs more paper than the shelf holds is refused, with the
  // number the counter can say out loud.
  const huge = priceMetered(pageList, { pages: paperAfter + 1, colour: false, duplex: false, paper: "A4" });
  await assert.rejects(
    completeSale({
      ctx,
      lines: [
        {
          product: copy,
          quantity: 1,
          unit: null,
          unitPrice: huge.totalUgx,
          meteredNote: "too many",
          consumables: [{ product: paper, quantity: huge.sheets }],
        },
      ],
      tenders: [{ method: "cash", amount: huge.totalUgx }],
    }),
    (error: unknown) => error instanceof PosError && /this job needs/.test(error.message),
  );

  /* ---------------------------------------------------------- the minute */

  const started = await startTimedSession({
    ctx,
    serviceId: timeList.id,
    stationName: "PC 3",
    customerName: "Brian",
    now: "2026-03-01T09:00:00.000Z",
  });
  assert.equal(started.status, "RUNNING");
  assert.equal(started.rate_per_minute_ugx, 1_000);

  // The same station cannot start twice while the first is live.
  await assert.rejects(
    startTimedSession({
      ctx,
      serviceId: timeList.id,
      stationName: "pc 3",
      now: "2026-03-01T09:01:00.000Z",
    }),
    (error: unknown) => error instanceof MeteredError && /already has someone/.test(error.message),
  );

  // Ten minutes, a five-minute pause, then five more run minutes.
  const paused = await pauseTimedSession({ ctx, sessionId: started.id, now: "2026-03-01T09:10:00.000Z" });
  assert.equal(paused.status, "PAUSED");
  const resumed = await resumeTimedSession({ ctx, sessionId: started.id, now: "2026-03-01T09:15:00.000Z" });
  assert.equal(resumed.status, "RUNNING");
  assert.equal(resumed.total_paused_sec, 300);

  // 09:00 → 09:20 is twenty minutes minus the five-minute pause: 15 minutes.
  const stopped = await stopTimedSession({ ctx, sessionId: started.id, now: "2026-03-01T09:20:00.000Z" });
  assert.equal(stopped.status, "STOPPED_UNPAID");
  assert.equal(stopped.total_ugx, 15_000);

  // The bill must agree with the frozen figure, to the shilling.
  await assert.rejects(
    completeSale({
      ctx,
      lines: [{ product: pc, quantity: 1, unit: null, unitPrice: 14_000, sessionId: started.id, meteredNote: "PC 3" }],
      tenders: [{ method: "cash", amount: 14_000 }],
    }),
    (error: unknown) => error instanceof PosError && /was stopped at/.test(error.message),
  );

  const billed = await completeSale({
    ctx,
    lines: [
      {
        product: pc,
        quantity: 1,
        unit: null,
        unitPrice: stopped.total_ugx,
        sessionId: started.id,
        meteredNote: "PC 3 · 15 min",
      },
    ],
    tenders: [{ method: "cash", amount: stopped.total_ugx }],
  });
  const settled = await db.timed_sessions.get(started.id);
  assert.equal(settled!.status, "PAID");
  assert.equal(settled!.sale_id, billed.sale.id);
  assert.equal(settled!.total_ugx, 15_000);

  // A void hands the minutes back unpaid — the clock ran, the money did not.
  await voidSale({ ctx, sale: billed.sale, reason: "Wrong customer on the bill" });
  const reopened = await db.timed_sessions.get(started.id);
  assert.equal(reopened!.status, "STOPPED_UNPAID");
  assert.equal(reopened!.sale_id, null);
  assert.equal(reopened!.total_ugx, 15_000);
  assert.match(reopened!.note!, /voided/);

  // Switched off, the calculator and the board stop adding work, and the price
  // lists stay exactly where they were.
  const { saveFeatureSelection } = await import("../lib/db/features.ts");
  const shop = await db.businesses.get(businessId);
  assert.ok(shop);
  await saveFeatureSelection({
    business: shop!,
    categoryId: "stationery_printing",
    enabledFeatures: [] as import("../lib/features/registry.ts").FeatureKey[],
  });
  await assert.rejects(
    startTimedSession({ ctx, serviceId: timeList.id, stationName: "PC 4" }),
    (error: unknown) => error instanceof MeteredError && error.code === "feature",
  );
  assert.equal((await db.metered_services.where("branch_id").equals(branchId).toArray()).length, 2);
});

test("metered stores are offline, additive and mirrored in Postgres", async () => {
  const { SCHEMA_VERSION, STORES, STORES_V19, STORES_V20, STORES_V21 } = await import("../lib/db/schema.ts");
  // v20 added the pass, the recipe book, the bays and the pumps; v21 added the
  // marketing module. The metered stores arrived in v19 and every phone that
  // already has them keeps them through both.
  assert.equal(SCHEMA_VERSION, 21);
  assert.equal(STORES_V21.metered_services, STORES.metered_services);
  assert.ok(STORES.metered_services.includes("branch_id"));
  assert.ok(STORES.timed_sessions.includes("status"));
  assert.equal(STORES_V20.metered_services, STORES.metered_services);
  assert.equal(STORES_V19.metered_services, STORES.metered_services);
  assert.equal(STORES_V19.timed_sessions, STORES.timed_sessions);

  const sql = await import("node:fs").then((fs) =>
    fs.readFileSync("supabase/migrations/0022_metered_services.sql", "utf8"),
  );
  assert.match(sql, /create table if not exists metered_services/);
  assert.match(sql, /create table if not exists timed_sessions/);
  assert.match(sql, /create type metered_billing_mode/);
  assert.match(sql, /create type timed_session_status/);
  assert.match(sql, /add column if not exists metered_note/);
  assert.match(sql, /enable row level security/);
});
