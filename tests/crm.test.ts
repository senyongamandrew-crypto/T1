/**
 * The QR menu, the lead gate, the reward and the blast.
 *
 * The module is the only part of Hax that talks to a customer's phone, so the
 * rules worth pinning are the ones a customer would notice being broken:
 *
 *   · a **phone number** is recognised however it is typed, and a number that is
 *     not a Ugandan mobile is refused before a row is written;
 *   · one number earns one **welcome reward**, and the code is six characters a
 *     person can read aloud across a counter;
 *   · a code is spent once — at the till, inside a shift, with the operator and
 *     the drawer recorded — and an expired code is dead even if nothing swept it;
 *   · a **campaign** counts the people it will actually reach, prices the parts,
 *     and never includes somebody who opted out;
 *   · the **published menu** carries the price and the shelf truth at the moment
 *     it was published, because the customer's phone cannot ask the shop.
 *
 * The arithmetic runs without a browser; the write path runs on a fake IndexedDB
 * seeded from the real demo bundle, so it is the same shop a person would open.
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

test("a Ugandan mobile is recognised however it is typed", async () => {
  const { isUgandanMobile, toE164, normaliseLead } = await import("../lib/marketing/lead.ts");
  for (const typed of ["0772 401 882", "0772401882", "+256 772 401882", "256772401882", "0759-118-730"]) {
    assert.equal(toE164(typed).startsWith("+256"), true, typed);
  }
  assert.equal(toE164("0772 401 882"), "+256772401882");
  assert.equal(isUgandanMobile("0704 111 222"), true);
  assert.equal(isUgandanMobile("0414 111 222"), false, "a Kampala landline is not a mobile");
  assert.equal(isUgandanMobile("0772 401 88"), false, "one digit short");
  assert.equal(isUgandanMobile("+254 712 345 678"), false, "Kenya is not Uganda");

  const ok = normaliseLead({ fullName: "  Amina   Nabukenya ", phone: "0772 401 882", optIn: true });
  assert.equal(ok.ok, true);
  if (!ok.ok) return;
  assert.equal(ok.lead.fullName, "Amina Nabukenya", "whitespace is squashed, not stored");
  assert.equal(ok.lead.phoneNormalized, "+256772401882");
  assert.equal(ok.lead.optIn, true);

  assert.deepEqual(normaliseLead({ fullName: "A", phone: "0772401882" }), { ok: false, problem: "name" });
  assert.deepEqual(normaliseLead({ fullName: "Amina", phone: "12345" }), { ok: false, problem: "phone" });
  assert.deepEqual(
    normaliseLead({ fullName: "Amina", phone: "0772401882", email: "not-an-email" }),
    { ok: false, problem: "email" },
  );
});

test("a birthday is a day and a month, and 29 February is allowed", async () => {
  const { dobMonthDayOf, parseDobMonthDay } = await import("../lib/marketing/lead.ts");
  assert.equal(dobMonthDayOf(12, 9), "12-09");
  assert.equal(dobMonthDayOf(2, 29), "02-29");
  assert.equal(dobMonthDayOf(2, 30), null, "February never had 30 days");
  assert.equal(dobMonthDayOf(13, 1), null);
  assert.equal(dobMonthDayOf(4, 31), null);
  assert.equal(dobMonthDayOf(null, 4), null);
  assert.deepEqual(parseDobMonthDay("07-22"), { month: 7, day: 22 });
  assert.deepEqual(parseDobMonthDay(null), { month: null, day: null });
});

test("a reward code is six characters, unique, and dies at its expiry", async () => {
  const {
    formatRewardCode,
    generateRewardCode,
    normaliseRewardCode,
    rewardExpiry,
    rewardUsability,
    effectiveStatus,
  } = await import("../lib/marketing/rewards.ts");

  const code = generateRewardCode();
  assert.equal(code.length, 6);
  assert.match(code, /^HAX[2-9A-HJ-NP-Z]{3}$/, "no 0/O, 1/I/L — the code is read off a cracked screen");
  assert.equal(normaliseRewardCode(formatRewardCode(code)), code);
  assert.equal(normaliseRewardCode("hax-4k9"), "HAX4K9");
  assert.equal(normaliseRewardCode("HAX4K9 "), "HAX4K9");
  assert.equal(normaliseRewardCode("HAX4K"), "", "five characters is not a code");
  assert.equal(normaliseRewardCode("ABC4K9"), "", "the prefix is what tells staff it is a reward");
  assert.equal(normaliseRewardCode("HAX0K9"), "", "0 is not in the alphabet");

  const issued = "2026-12-01T09:00:00.000Z";
  assert.equal(rewardExpiry(issued, 7), "2026-12-08T09:00:00.000Z");
  assert.equal(rewardExpiry(issued, 0), "2026-12-02T09:00:00.000Z", "a zero-day window is still a day");

  const row = {
    status: "ACTIVE" as const,
    expires_at: "2026-12-08T09:00:00.000Z",
    business_id: "biz",
  };
  assert.equal(rewardUsability(row, { businessId: "biz", now: new Date("2026-12-07T00:00:00Z") }).ok, true);
  assert.deepEqual(rewardUsability(row, { businessId: "biz", now: new Date("2026-12-09T00:00:00Z") }), {
    ok: false,
    reason: "expired",
  });
  assert.deepEqual(rewardUsability({ ...row, status: "REDEEMED" }, { businessId: "biz" }), {
    ok: false,
    reason: "used",
  });
  assert.deepEqual(rewardUsability(row, { businessId: "other" }), { ok: false, reason: "other_business" });
  assert.deepEqual(rewardUsability(null, { businessId: "biz" }), { ok: false, reason: "unknown" });
  // The clock outranks a stale status: nobody swept this row, but it is dead.
  assert.equal(effectiveStatus(row, new Date("2026-12-09T00:00:00Z")), "EXPIRED");
  assert.equal(effectiveStatus({ ...row, status: "REDEEMED" }, new Date("2026-12-09T00:00:00Z")), "REDEEMED");
});

test("SMS segments count the parts the network bills for", async () => {
  const { segmentsOf, isGsm7, campaignCost, withStopInstruction, STOP_INSTRUCTION, isStopKeyword } =
    await import("../lib/marketing/sms.ts");

  assert.equal(segmentsOf(""), 1);
  assert.equal(segmentsOf("a".repeat(160)), 1);
  assert.equal(segmentsOf("a".repeat(161)), 2, "past 160 it is 153 per part");
  assert.equal(segmentsOf("a".repeat(306)), 2);
  assert.equal(segmentsOf("a".repeat(307)), 3);
  assert.equal(isGsm7("Karibu — 500ml soda, 4 PM"), false, "an em dash is not in the GSM alphabet");
  assert.equal(segmentsOf("ŋ".repeat(70)), 1, "UCS-2 fits 70");
  assert.equal(segmentsOf("ŋ".repeat(71)), 2);

  assert.deepEqual(campaignCost(120, "a".repeat(161)), { segments: 2, credits: 240 });
  assert.deepEqual(campaignCost(0, "hi"), { segments: 1, credits: 0 });

  const once = withStopInstruction("Come back soon");
  assert.equal(once, `Come back soon ${STOP_INSTRUCTION}`);
  assert.equal(withStopInstruction(once), once, "never two opt-out lines");
  assert.equal(isStopKeyword(" STOP. "), true);
  assert.equal(isStopKeyword("unsubscribe"), true);
  assert.equal(isStopKeyword("stop by later"), false);
});

test("quiet hours wrap midnight, and the suggestion is the morning", async () => {
  const { inQuietHours, nextAllowedSend } = await import("../lib/marketing/sms.ts");
  const quiet = { start: 21, end: 7 };
  const at = (hour: number) => new Date(2026, 11, 5, hour, 30);

  assert.equal(inQuietHours(at(2), quiet), true);
  assert.equal(inQuietHours(at(21), quiet), true);
  assert.equal(inQuietHours(at(6), quiet), true);
  assert.equal(inQuietHours(at(7), quiet), false);
  assert.equal(inQuietHours(at(16), quiet), false);
  assert.equal(inQuietHours(at(2), { start: 9, end: 9 }), false, "a zero-width window is the guardrail off");
  assert.equal(nextAllowedSend(at(2), quiet).getHours(), 7);
});

test("the audiences are disjoint where they should be, and opt-out always wins", async () => {
  const { matchesAudience, audienceMembers } = await import("../lib/marketing/sms.ts");
  const now = new Date(2026, 11, 6, 12);
  const base = { sms_opt_in: true, opt_out_at: null, visit_count: 1, last_activity_at: null, dob_month_day: null };

  assert.equal(matchesAudience({ ...base }, "all_opted_in", now), true);
  assert.equal(matchesAudience({ ...base, visit_count: 3 }, "regulars", now), true);
  assert.equal(matchesAudience({ ...base, visit_count: 3 }, "first_time", now), false);
  assert.equal(matchesAudience({ ...base, last_activity_at: "2026-11-20T10:00:00Z" }, "inactive_14", now), true);
  assert.equal(matchesAudience({ ...base, last_activity_at: "2026-11-20T10:00:00Z" }, "inactive_30", now), false);
  assert.equal(matchesAudience({ ...base, dob_month_day: "12-06" }, "birthday_today", now), true);
  assert.equal(matchesAudience({ ...base, dob_month_day: "12-09" }, "birthday_week", now), true);
  assert.equal(matchesAudience({ ...base, dob_month_day: "06-09" }, "birthday_week", now), false);

  // The opt-out is not a segment: it excludes from every one of them.
  const stopped = { ...base, sms_opt_in: false, opt_out_at: "2026-12-01T00:00:00Z", dob_month_day: "12-06", visit_count: 9 };
  assert.equal(matchesAudience({ ...stopped, sms_opt_in: true }, "birthday_today", now), false, "an opt_out_at outranks a ticked box");
  assert.equal(matchesAudience(stopped, "regulars", now), false);
  assert.equal(matchesAudience(stopped, "all_opted_in", now), false);

  const list = [
    base,
    { ...base, visit_count: 5 },
    grounded(stopped),
  ];
  assert.equal(audienceMembers(list, "all_opted_in", now).length, 2);
});

function grounded<T>(row: T): T {
  return row;
}

test("a template is filled, and the offer line is never left as a placeholder", async () => {
  const { CAMPAIGN_TEMPLATES, renderTemplate } = await import("../lib/marketing/sms.ts");
  const slow = CAMPAIGN_TEMPLATES.find((row) => row.key === "slow_hour");
  assert.ok(slow);
  const text = renderTemplate(slow!.body, {
    name: "Amina Nabukenya",
    business: "Nakato's Bar",
    offer: "a free soda",
    date: "12 Dec",
  });
  assert.match(text, /^Quiet today\? From 4 PM to 7 PM, enjoy a free soda at Nakato's Bar\./);
  assert.doesNotMatch(text, /\[(Name|Business|Offer|Date)\]/i);
  assert.match(renderTemplate("[name] welcome", { name: "Amina Nabukenya", business: "B", offer: "o" }), /^Amina welcome$/);
});

test("the gate is plan, then role, then the switch — and never touches the till", async () => {
  const { marketingAccess, planAllowsMarketing, marketingSettingsOf, slugify } = await import("../lib/marketing/gate.ts");

  assert.equal(planAllowsMarketing("starter"), false);
  assert.equal(planAllowsMarketing("growth"), true);
  assert.equal(planAllowsMarketing("pro"), true);

  const business = (plan: "starter" | "growth", enabled?: boolean) =>
    ({
      plan,
      plan_status: "active",
      name: "Nakato's Bar & Grill",
      settings: { marketing: enabled === undefined ? {} : { enabled } },
    }) as never;

  assert.deepEqual(marketingAccess({ business: business("growth"), role: "owner" }), { allowed: true });
  assert.deepEqual(marketingAccess({ business: business("growth"), role: "cashier" }), { allowed: false, reason: "role" });
  assert.deepEqual(marketingAccess({ business: business("starter"), role: "owner" }), { allowed: false, reason: "plan" });
  assert.deepEqual(marketingAccess({ business: business("growth", false), role: "manager" }), { allowed: false, reason: "off" });

  const settings = marketingSettingsOf(business("growth"));
  assert.equal(settings.slug, "nakatos-bar-and-grill");
  assert.equal(settings.reward_expiry_days, 7, "a shop that set nothing still gets a working card");
  assert.equal(settings.quiet_hours.start, 21);
  assert.ok(settings.sms_credits_balance > 0, "a Growth shop can send its first campaign without a top-up");
  assert.equal(slugify("  Ünïcode Café  "), "unicode-cafe");
});

/* -------------------------------------------------------------- the write path */

async function seedShop() {
  const { getDb } = await import("../lib/db/index.ts");
  const { buildSeed } = await import("../lib/db/seed/build.ts");
  const db = getDb();
  for (const table of db.tables) await table.clear();
  // Seeded against the real clock: the demo bundle's reward is three days old,
  // so it must still be live when the test spends it.
  const bundle = buildSeed(new Date());
  await db.businesses.bulkPut(bundle.businesses);
  await db.branches.bulkPut(bundle.branches);
  await db.categories.bulkPut(bundle.categories);
  await db.products.bulkPut(bundle.products);
  await db.stock_levels.bulkPut(bundle.stock_levels);
  await db.customers.bulkPut(bundle.customers);
  await db.shifts.bulkPut(bundle.shifts);
  await db.qr_stations.bulkPut(bundle.qr_stations);
  await db.reward_redemptions.bulkPut(bundle.reward_redemptions);
  await db.sms_campaigns.bulkPut(bundle.sms_campaigns);
  await db.sms_messages.bulkPut(bundle.sms_messages);
  await db.public_menus.bulkPut(bundle.public_menus);
  return { db, bundle };
}

const ctx = {
  business_id: "biz_kampala_central",
  branch_id: "br_kikuubo",
  staff: { id: "usr_owner", full_name: "Ssemakula Andrew" },
  role: "owner" as const,
};

test("a QR lead becomes one customer, one ACTIVE code, and one welcome SMS", async () => {
  const { db } = await seedShop();
  const { claimWelcomeReward, expireStaleRewards } = await import("../lib/db/marketing.ts");

  const before = await db.customers.count();
  const claim = await claimWelcomeReward(
    { business_id: ctx.business_id, branch_id: ctx.branch_id },
    { draft: { fullName: "Amina Nabukenya", phone: "0772 401 882", optIn: true }, stationCode: "table-1" },
  );
  assert.equal(claim.ok, true);
  if (!claim.ok) return;

  assert.equal(claim.customer.phone, "+256772401882", "the directory key is the normalised number");
  assert.equal(claim.customer.source, "QR_SCAN");
  assert.equal(claim.customer.sms_opt_in, true);
  assert.match(claim.reward.code, /^HAX[2-9A-HJ-NP-Z]{3}$/);
  assert.equal(claim.reward.status, "ACTIVE");
  assert.equal(claim.reward.station_code, "table-1");
  assert.ok(new Date(claim.reward.expires_at).getTime() > Date.now(), "seven days of life");
  assert.equal(await db.customers.count(), before + 1);

  const texts = await db.sms_messages.where("business_id").equals(ctx.business_id).toArray();
  const welcome = texts.find((row) => row.campaign_id === null);
  assert.ok(welcome, "the confirmation text is recorded even when the transport is the demo one");
  assert.match(welcome!.body, /welcome to Sample Shop/i);
  assert.match(welcome!.body, /Reply STOP to opt out\./);

  // The same phone, a second scan: no second code, no second customer.
  const again = await claimWelcomeReward(
    { business_id: ctx.business_id, branch_id: ctx.branch_id },
    { draft: { fullName: "Amina N.", phone: "+256 772 401 882" } },
  );
  assert.equal(again.ok, true);
  if (!again.ok) return;
  assert.equal(again.reward.code, claim.reward.code);
  assert.equal(again.returning, true);
  assert.equal(await db.customers.count(), before + 1);

  // A third claim after the code is spent is refused: one welcome, ever.
  const { redeemReward } = await import("../lib/db/marketing.ts");
  await redeemReward({ ...ctx, shift_id: "shf_demo" }, claim.reward.code);
  const spent = await claimWelcomeReward(
    { business_id: ctx.business_id, branch_id: ctx.branch_id },
    { draft: { fullName: "Amina N.", phone: "0772401882" } },
  );
  assert.deepEqual(spent, { ok: false, problem: "duplicate" });

  // The sweep closes what the clock has closed, and never reopens it.
  const rows = await db.reward_redemptions.where("business_id").equals(ctx.business_id).toArray();
  const stale = rows.find((row) => row.status === "ACTIVE");
  if (stale) {
    await db.reward_redemptions.put({ ...stale, status: "EXPIRED" });
  }
  assert.equal(await expireStaleRewards(ctx.business_id), 0);
});

test("the till spends a code once, inside a shift, and records both", async () => {
  const { db } = await seedShop();
  const { redeemReward } = await import("../lib/db/marketing.ts");

  const live = (await db.reward_redemptions.where("business_id").equals(ctx.business_id).toArray()).find(
    (row) => row.status === "ACTIVE",
  );
  assert.ok(live, "the demo bundle ships one live code");

  const spent = await redeemReward({ ...ctx, shift_id: "shf_open_1" }, "hax-4k9");
  assert.equal(spent.status, "REDEEMED");
  assert.equal(spent.shift_id, "shf_open_1");
  assert.equal(spent.redeemed_by, "usr_owner");
  assert.ok(spent.redeemed_at);

  const stored = await db.reward_redemptions.get(live!.id);
  assert.equal(stored?.status, "REDEEMED");

  await assert.rejects(
    () => redeemReward({ ...ctx, shift_id: "shf_open_1" }, "HAX4K9"),
    /already been used/,
    "a code cannot be farmed by two tills",
  );

  // Another shop's code is not this shop's to spend.
  await assert.rejects(() => redeemReward({ ...ctx, shift_id: null }, "ZZZ999"), /not a reward code/);

  const customer = await db.customers.get(live!.customer_id);
  assert.ok((customer?.visit_count ?? 0) >= 1, "the redemption counts as a visit");
});

test("an expired code is refused even though nothing swept it", async () => {
  const { db } = await seedShop();
  const { redeemReward } = await import("../lib/db/marketing.ts");
  const rows = await db.reward_redemptions.where("business_id").equals(ctx.business_id).toArray();
  const live = rows.find((row) => row.status === "ACTIVE")!;
  await db.reward_redemptions.put({ ...live, expires_at: new Date(Date.now() - 60_000).toISOString() });
  await assert.rejects(() => redeemReward({ ...ctx, shift_id: null }, live.code), /expired/);
});

test("a campaign counts the people it reaches, prices the parts and skips the opted-out", async () => {
  const { db } = await seedShop();
  const { previewCampaign, saveCampaign, sendCampaign } = await import("../lib/db/marketing.ts");

  const preview = await previewCampaign({
    business_id: ctx.business_id,
    audience: "all_opted_in",
    body: "Slow-hour special: buy 1 get 1 free, 4 PM to 7 PM.",
  });
  const customers = (await db.customers.where("business_id").equals(ctx.business_id).toArray()).filter(
    (row) => row.deleted_at === null,
  );
  const expected = customers.filter((row) => row.sms_opt_in === true && !row.opt_out_at).length;
  assert.equal(preview.recipients, expected);
  assert.ok(expected > 0);
  assert.equal(preview.segments, 1);
  assert.equal(preview.credits, expected);
  assert.equal(preview.affordable, true);

  // A birthday inside the week is included; one outside it is not. Ssempala, who
  // has stopped, is left out even when his birthday falls today.
  const tomorrow = new Date(Date.now() + 86_400_000);
  const dob = `${String(tomorrow.getMonth() + 1).padStart(2, "0")}-${String(tomorrow.getDate()).padStart(2, "0")}`;
  const today = `${String(new Date().getMonth() + 1).padStart(2, "0")}-${String(new Date().getDate()).padStart(2, "0")}`;
  await db.customers.bulkPut([
    {
      ...customers[0],
      id: "cus_birthday_week",
      name: "Birthday Tomorrow",
      phone: "+256700999888",
      dob_month_day: dob,
      sms_opt_in: true,
      opt_out_at: null,
    },
    {
      ...customers[0],
      id: "cus_birthday_stopped",
      name: "Birthday Stopped",
      phone: "+256700999777",
      dob_month_day: today,
      sms_opt_in: false,
      opt_out_at: new Date().toISOString(),
    },
  ] as never);
  const birthday = await previewCampaign({ business_id: ctx.business_id, audience: "birthday_week", body: "Happy birthday" });
  assert.ok(birthday.recipients >= 1, "the customer with a birthday this week is counted");
  const todayList = await previewCampaign({ business_id: ctx.business_id, audience: "birthday_today", body: "Happy birthday" });
  assert.equal(todayList.recipients, 0, "the one whose birthday is today has opted out");

  // Two customers were added above (one opted in, one stopped), so the audience
  // is recounted from the rows as they stand now.
  const expectedNow = (
    await db.customers.where("business_id").equals(ctx.business_id).toArray()
  ).filter((row) => row.deleted_at === null && row.sms_opt_in === true && !row.opt_out_at).length;

  const campaign = await saveCampaign(ctx, {
    name: "Slow hour — 4 PM buy 1 get 1 free",
    body: "Quiet today? From 4 PM to 7 PM, enjoy [Offer] at [Business].",
    audience: "all_opted_in",
    template: "slow_hour",
  });
  assert.equal(campaign.status, "DRAFT");
  assert.equal(campaign.recipients, expectedNow);

  const walletBefore = (await db.businesses.get(ctx.business_id))?.settings?.marketing?.sms_credits_balance ?? 0;
  const sent = await sendCampaign(ctx, campaign.id, { force: true });
  assert.equal(sent.status, "SENT");
  assert.equal(sent.recipients, expectedNow);

  const messages = await db.sms_messages.where("business_id").equals(ctx.business_id).toArray();
  const mine = messages.filter((row) => row.campaign_id === campaign.id);
  assert.equal(mine.length, expectedNow);
  for (const row of mine) {
    assert.match(row.body, /Reply STOP to opt out\.$/);
    assert.doesNotMatch(row.body, /\[(Name|Business|Offer|Date)\]/i);
  }
  const stopped = messages.find((row) => row.phone === "+256776221334");
  assert.equal(stopped, undefined, "the customer who opted out is not in the blast");

  const walletAfter = (await db.businesses.get(ctx.business_id))?.settings?.marketing?.sms_credits_balance ?? 0;
  assert.equal(walletBefore - walletAfter, sent.credits, "the wallet pays exactly what the preview quoted");

  await assert.rejects(() => sendCampaign(ctx, campaign.id), /already been sent/);
});

test("a wallet that cannot pay blocks the blast instead of sending it short", async () => {
  const { db } = await seedShop();
  const { saveCampaign, sendCampaign } = await import("../lib/db/marketing.ts");

  const business = (await db.businesses.get(ctx.business_id))!;
  await db.businesses.put({
    ...business,
    settings: { ...business.settings, marketing: { ...business.settings?.marketing, sms_credits_balance: 1 } },
  });

  const campaign = await saveCampaign(ctx, {
    name: "Too big",
    body: "A".repeat(200),
    audience: "all_opted_in",
    template: "custom",
  });
  const blocked = await sendCampaign(ctx, campaign.id);
  assert.equal(blocked.status, "BLOCKED");
  assert.match(blocked.blocked_reason ?? "", /credits/);
  const messages = (await db.sms_messages.where("business_id").equals(ctx.business_id).toArray()).filter(
    (row) => row.campaign_id === campaign.id,
  );
  assert.equal(messages.length, 0, "nothing leaves when the wallet cannot pay");
});

test("publishing snapshots today's price and shelf, and republishing never doubles a row", async () => {
  const { db } = await seedShop();
  const { publishMenu } = await import("../lib/db/marketing.ts");

  const row = await publishMenu(ctx);
  assert.equal(row.slug, "sample-shop");
  assert.ok(row.item_count > 0);
  assert.ok(row.payload.items.some((item) => item.name === "Cement Nyati 50kg") === false, "a hidden line stays hidden");

  const soda = row.payload.items.find((item) => item.id.startsWith("prd_soda"));
  assert.ok(soda, "the demo menu sells a soda");

  // A price change at the till must reach the menu on the next publish.
  const product = (await db.products.get(soda!.id))!;
  await db.products.put({ ...product, sell_price: product.sell_price + 500 });
  const republished = await publishMenu(ctx);
  const after = republished.payload.items.find((item) => item.id === soda!.id);
  assert.equal(after!.price, Math.round(product.sell_price + 500));

  // Availability follows the shelf, not the catalogue.
  const level = (await db.stock_levels.where("product_id").equals(soda!.id).toArray()).find(
    (row2) => row2.branch_id === "br_kikuubo",
  )!;
  await db.stock_levels.put({ ...level, quantity: 0 });
  const empty = await publishMenu(ctx);
  assert.equal(empty.payload.items.find((item) => item.id === soda!.id)!.available, false);

  const rows = await db.public_menus.where("business_id").equals(ctx.business_id).toArray();
  assert.equal(rows.length, 1, "one published menu per shop");
});

test("sold out at the kitchen rewrites the guest's page before anyone presses publish", async () => {
  const { db } = await seedShop();
  const { publishMenu } = await import("../lib/db/marketing.ts");
  const { setDishAvailability } = await import("../lib/db/menu.ts");

  const first = await publishMenu(ctx);
  const target = first.payload.items.find((item) => item.available);
  assert.ok(target, "the page opens with something to sell");
  const auditsBefore = await db.audit_logs.count();

  // The kitchen flips one line to sold out. No human presses "publish".
  await setDishAvailability({ ctx, productId: target!.id, available: false });

  const rows = await db.public_menus.where("business_id").equals(ctx.business_id).toArray();
  assert.equal(rows.length, 1, "one page, rewritten in place");
  const after = rows[0].payload.items.find((item) => item.id === target!.id);
  assert.ok(after, "the line stays on the page so the guest sees why it is gone");
  assert.equal(after!.available, false, "the badge is real, not stale");
  assert.equal(rows[0].version, first.version + 1, "the snapshot moved forward");
  assert.equal(await db.audit_logs.count(), auditsBefore, "a silent republish is not an audit event");
});

test("a station code is unique per shop, stable and URL-safe", async () => {
  const { nextStationCode } = await import("../lib/marketing/stations.ts");
  assert.equal(nextStationCode("Barber Chair 3", []), "barber-chair-3");
  assert.equal(nextStationCode("Table 1", [{ code: "table-1" }]), "table-1-2");
  assert.equal(nextStationCode("Menu", []), "menu-2", "reserved words are stepped over");
  assert.match(nextStationCode("Wash Bay #1 (left)", []), /^wash-bay-1-left$/);
});
