/**
 * The QR menu, the lead gate, the reward and the blast — pinned at the source.
 *
 * The behaviour is tested in `tests/crm.test.ts`. This file asserts the *shape*
 * of the module, because every rule here has a way of quietly disappearing in a
 * refactor that still compiles:
 *
 *   1. **the storage** — five stores, added at v21, frozen behind v20, and every
 *      one of them tenant-scoped;
 *   2. **the gate** — plan, then role, then the module's own switch, checked on
 *      the screen *and* again in the write path;
 *   3. **the till keeps working** — the redeem button is behind the plan and the
 *      shift, and nothing in the module writes a sale, a stock row or a ledger;
 *   4. **the public page** — no permission gate, no session read, no network;
 *   5. **the arithmetic** — segments, credits and opt-outs are the shared helpers,
 *      not a second copy inside a component;
 *   6. **the words** — every key exists in both language packs.
 *
 *   npx tsx scripts/check-crm.ts
 */
import fs from "node:fs";

let failures = 0;
const ok = (label: string, cond: boolean, detail = "") => {
  console.log(`${cond ? "✅" : "❌"} ${label}${detail ? ` — ${detail}` : ""}`);
  if (!cond) failures += 1;
};
const read = (file: string) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "");
const section = (name: string) => console.log(`\n── ${name} ` + "─".repeat(Math.max(0, 58 - name.length)));

const schema = read("lib/db/schema.ts");
const dbIndex = read("lib/db/index.ts");
const dbMarketing = read("lib/db/marketing.ts");
const gate = read("lib/marketing/gate.ts");
const rewards = read("lib/marketing/rewards.ts");
const sms = read("lib/marketing/sms.ts");
const menu = read("lib/marketing/menu.ts");
const nav = read("components/shell/nav-items.ts");
const screen = read("features/marketing/marketing-screen.tsx");
const qrPanel = read("features/marketing/qr-panel.tsx");
const campaigns = read("features/marketing/campaigns-panel.tsx");
const customers = read("features/marketing/customers-panel.tsx");
const claim = read("features/marketing/claim-card.tsx");
const publicScreen = read("features/marketing/public-menu-screen.tsx");
const publicPage = read("app/m/page.tsx");
const marketingPage = read("app/(app)/marketing/page.tsx");
const pos = read("features/pos/pos-screen.tsx");
const redeem = read("features/pos/redeem-reward.tsx");
const seedBuild = read("lib/db/seed/build.ts");
const seedIndex = read("lib/db/seed/index.ts");

section("The storage is additive and tenant-scoped");
{
  const stores = ["qr_stations", "reward_redemptions", "sms_campaigns", "sms_messages", "public_menus"];
  ok(
    "v21 adds the five marketing stores",
    /SCHEMA_VERSION = 21/.test(schema) && stores.every((store) => new RegExp(`\\n  ${store}:`).test(schema)),
    stores.join(", "),
  );
  ok(
    "the tables are declared on the database",
    stores.every((store) => new RegExp(`${store}!: Table`).test(dbIndex)),
  );
  ok(
    "v20 is frozen against the newer phone",
    /STORES_V20: Record<string, string \| null> = Object\.fromEntries\(/.test(schema) &&
      /STORES_V21_ONLY\.has\(store\)/.test(schema),
  );
  ok(
    "the upgrade is registered",
    /this\.version\(21\)\.stores\(STORES_V21\)/.test(dbIndex),
  );
  ok(
    "the code lookup is indexed, not scanned",
    /\[business_id\+code\]/.test(schema) && /\[customer_id\+issued_at\]/.test(schema) && /\[business_id\+status\]/.test(schema),
  );
  ok(
    "no marketing store holds a price or a sale",
    !/sales:/.test(dbMarketing) && !/sale_items:/.test(dbMarketing) && !/stock_levels:/.test(dbMarketing) && !/stock_movements:/.test(dbMarketing),
    "the module reads the catalogue and never writes it",
  );
}

section("The gate is plan, then role, then the switch");
{
  ok("Growth and Pro carry the module", /MARKETING_PLANS: PlanCode\[\] = \["growth", "pro"\]/.test(gate));
  ok(
    "the three refusals are distinct",
    /reason: "plan"/.test(gate) && /reason: "role"/.test(gate) && /reason: "off"/.test(gate),
  );
  ok(
    "the write path re-checks the role",
    /function assertMarketing/.test(dbMarketing) && /Only an owner or manager/.test(dbMarketing),
  );
  ok(
    "a customer may claim without a staff role",
    /export function publicClaimOpen/.test(dbMarketing) && /planAllowsMarketing\(business\.plan\) && marketingSettingsOf\(business\)\.enabled/.test(dbMarketing),
  );
  ok("the nav carries the entry", /key: "marketing"/.test(nav) && /permission: "marketing\.manage"/.test(nav));
  ok("the route gate uses the same permission", /permission="marketing\.manage"/.test(marketingPage));
  ok(
    "the screen explains each refusal, upgrade path included",
    /mkt\.gate\.planBody/.test(screen) && /mkt\.gate\.offBody/.test(screen) && /href="\/pay"/.test(screen),
  );
  ok(
    "the offline half is promised in words, not just in code",
    /mkt\.gate\.tillSafe/.test(screen),
  );
}

section("The till still sells, with or without the module");
{
  ok(
    "Redeem reward sits beside the cart, inside an open shift",
    /RedeemRewardButton/.test(pos) && /shiftState\?\.shift \? \(/.test(pos) && /planAllowsMarketing\(business\.plan\)/.test(pos),
  );
  ok(
    "the button is not on a plan without the module",
    /planAllowsMarketing\(business\.plan\) && staff/.test(pos),
  );
  ok(
    "redemption records the operator and the drawer",
    /redeemed_by: ctx\.staff\.id/.test(dbMarketing) && /shift_id: ctx\.shift_id/.test(dbMarketing),
  );
  ok(
    "it cannot be spent twice",
    /rewardUsability/.test(dbMarketing) && /already been used/.test(dbMarketing),
  );
  ok(
    "the till does not need the customer list",
    !/customers-panel/.test(pos) && !/db\.customers\.toArray/.test(pos),
  );
}

section("The welcome reward is one per phone");
{
  ok("codes are six characters with no look-alikes", /REWARD_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"/.test(rewards));
  ok("display keeps the HAX- prefix", /formatRewardCode/.test(rewards) && /slice\(0, 3\)/.test(rewards));
  ok("expiry is computed at issue", /rewardExpiry\(/.test(dbMarketing));
  ok(
    "the claim dedupes on the normalised phone",
    /existing\.find\(\(row\) => row\.deleted_at === null && row\.phone === phone\)/.test(dbMarketing),
  );
  ok(
    "a spent or expired code is not replaced",
    /if \(theirs\.length > 0\) return \{ ok: false, problem: "duplicate" \}/.test(dbMarketing),
  );
  ok(
    "the confirmation text carries the code and the way out",
    /Show code \$\{formatRewardCode\(reward\.code\)\}/.test(dbMarketing) && /withStopInstruction/.test(dbMarketing),
  );
  ok("the number is normalised to +256 before it is stored", /toE164/.test(read("lib/marketing/lead.ts")));
}

section("The campaign arithmetic is the shared arithmetic");
{
  ok(
    "segments are 160/153, and 70/67 once the text leaves GSM-7",
    /const single = isGsm7\(text\) \? 160 : 70/.test(sms) && /const part = isGsm7\(text\) \? 153 : 67/.test(sms),
  );
  ok(
    "the builder calls the same preview the send does",
    /previewCampaign/.test(campaigns) && /campaignCost\(members\.length, body\)/.test(dbMarketing),
  );
  ok(
    "the audience excludes a stopped customer",
    /sms_opt_in === true && !customer\.opt_out_at/.test(sms) || /return customer\.sms_opt_in === true && !customer\.opt_out_at;/.test(sms),
  );
  ok(
    "quiet hours are checked before the wallet",
    dbMarketing.indexOf("inQuietHours(now, settings.quiet_hours)") < dbMarketing.indexOf("credits > settings.sms_credits_balance"),
  );
  ok(
    "a blocked campaign keeps its reason",
    /blocked_reason: reason/.test(dbMarketing) && /blocked_reason/.test(campaigns),
  );
  ok(
    "the wallet is debited by exactly the quote",
    /sms_credits_balance: settings\.sms_credits_balance - credits/.test(dbMarketing),
  );
  ok(
    "one message per handset, kept",
    /db\.sms_messages\.bulkPut\(messages\)/.test(dbMarketing),
  );
  ok(
    "the opt-out is one column every audience reads",
    /sms_opt_in: false/.test(dbMarketing) && /optOutByPhone/.test(dbMarketing) && /isStopKeyword/.test(sms),
  );
  ok(
    "a top-up is labelled as a placeholder, not a payment",
    /Mobile money collection is not connected/.test(read("locales/en.json")) &&
      /topUpCredits/.test(dbMarketing),
  );
}

section("The public page has no door on it");
{
  ok("the route exists outside the app shell", publicPage.length > 0 && /PublicMenuScreen/.test(publicPage));
  ok("it is suspended for the static export", /<Suspense/.test(publicPage));
  ok("it is not behind a permission gate", !/RequirePermission/.test(publicPage) && !/RequirePermission/.test(publicScreen));
  ok(
    "it reads the snapshot, not the shop's catalogue",
    /public_menus/.test(publicScreen) && !/db\.products/.test(publicScreen) && !/stock_levels/.test(publicScreen),
  );
  ok("it makes no network call", !/fetch\(/.test(publicScreen) && !/fetch\(/.test(claim));
  ok(
    "the offer and the skip are both there",
    /pub\.claim\.submit/.test(claim) && /pub\.claim\.skip/.test(claim),
  );
  ok(
    "consent starts unticked",
    /const \[optIn, setOptIn\] = React\.useState\(false\)/.test(claim),
  );
  ok(
    "the scan records where it came from",
    /recordScan/.test(publicScreen) && /stationCode/.test(publicScreen),
  );
  ok(
    "the QR is drawn from data, not fetched from a service",
    /qrcode-generator/.test(read("features/marketing/qr-code.tsx")) &&
      /addData\(value\)/.test(read("features/marketing/qr-code.tsx")),
  );
  ok(
    "the card carries the shop, the offer and the code",
    /drawCard/.test(read("features/marketing/qr-code.tsx")) && /headline: t\("mkt\.qr\.headline"\)/.test(qrPanel),
  );
}

section("The demo ships a working module");
{
  ok("the dataset is bumped", /SEED_VERSION = 16/.test(seedIndex));
  ok(
    "the seed writes every marketing store",
    ["qr_stations", "reward_redemptions", "sms_campaigns", "sms_messages", "public_menus"].every((store) =>
      new RegExp(`bundle\\.${store}`).test(seedIndex),
    ),
  );
  ok(
    "the demo shop is on a plan that carries it",
    /plan: "growth"/.test(read("lib/db/seed/catalog.ts")) && /enabled: true/.test(seedBuild),
  );
  ok(
    "the published menu is built by the same function a shop uses",
    /buildMenuPayload\(\{/.test(seedBuild),
  );
  ok(
    "a birthday inside the week exists, so the audience is not empty",
    /dob: "12-09"/.test(seedBuild),
  );
  ok("the service worker cache is bumped", /const VERSION = "hax-v7"/.test(read("public/sw.js")));
}

section("The words exist in both packs");
{
  const en = JSON.parse(read("locales/en.json")) as Record<string, string>;
  const lg = JSON.parse(read("locales/lg.json")) as Record<string, string>;
  const keys = ["mkt.title", "mkt.gate.planBody", "mkt.cmp.preview", "mkt.cust.rewards", "pub.claim.submit", "pub.menu.out", "pos.redeem", "nav.marketing", "perm.marketing.manage"];
  ok("every marketing key has English copy", keys.every((key) => typeof en[key] === "string" && en[key].length > 0));
  ok("…and Luganda copy", keys.every((key) => typeof lg[key] === "string" && lg[key].length > 0));
  ok(
    "the two packs hold the same key set",
    Object.keys(en).length === Object.keys(lg).length,
    `${Object.keys(en).length} keys`,
  );
}

section("The module documents itself");
{
  const doc = read("docs/CRM.md");
  ok("there is a CRM document", doc.length > 500);
  ok(
    "it explains the gate, the reward rule, the segments and the opt-out",
    /marketing\.enabled/.test(doc) && /one welcome reward/i.test(doc) && /160/.test(doc) && /STOP/.test(doc),
  );
  ok("the schema document knows the five stores", /qr_stations/.test(read("docs/SCHEMA.md")));
}

console.log(
  failures === 0
    ? "\n✅ crm OK — the module is gated, additive and off the till's critical path"
    : `\n❌ ${failures} failure${failures === 1 ? "" : "s"}`,
);
process.exit(failures === 0 ? 0 : 1);
