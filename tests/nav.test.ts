/**
 * The bottom bar's shape.
 *
 * Two things broke on a real phone and both are pinned here: the bar drew one
 * tab per screen, so eight screens became eight columns and the last label
 * rendered as `CRM & Ma`; and there was nowhere else for a screen to live. The
 * rule now is five taps at most — four screens plus `More`, which holds the rest
 * with room for a label and a line of description.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const ROOT = new URL("../", import.meta.url).pathname;

async function navModule() {
  return import("../components/shell/nav-items.ts");
}

/** The retail owner's bar: everything a general shop can open, no service bench. */
function ownerItems(mod: Awaited<ReturnType<typeof navModule>>) {
  return mod.visibleNav(() => true, () => false);
}

/** The same owner in a shop that also runs chairs — one extra screen. */
function serviceShopItems(mod: Awaited<ReturnType<typeof navModule>>) {
  return mod.visibleNav(() => true, () => true);
}

test("the owner's eight screens collapse to four tabs and a More sheet", async () => {
  const mod = await navModule();
  const items = ownerItems(mod);
  assert.equal(items.length, 8, "the retail owner has eight screens");

  const { primary, overflow } = mod.mobileNav(items);
  assert.equal(mod.MOBILE_TABS, 5, "five taps is the ceiling");
  assert.equal(primary.length + (overflow.length ? 1 : 0), 5, "four tabs + More, never six");
  assert.deepEqual(
    primary.map((item) => item.key),
    ["home", "sell", "stock", "ledgers"],
    "Home, Sell, Stock, Ledgers stay in the bar",
  );
  assert.deepEqual(
    overflow.map((item) => item.key),
    ["growth", "team", "audit", "marketing"],
    "Growth, Team, Audit and CRM & Marketing move into More",
  );
  // The clipped label is the reason this exists: it must not be in the bar at all.
  assert.ok(!primary.some((item) => item.key === "marketing"));
});

test("the bar never reorders or drops a screen", async () => {
  const mod = await navModule();
  const items = ownerItems(mod);
  const { primary, overflow } = mod.mobileNav(items);

  assert.equal(primary.length + overflow.length, items.length, "every screen survives the split");
  assert.deepEqual(
    [...primary, ...overflow].map((item) => item.key).sort(),
    items.map((item) => item.key).sort(),
    "…exactly once each",
  );
  const hrefs = items.map((item) => item.href);
  const ordered = (subset: typeof items) =>
    subset.every((item, index) => index === 0 || hrefs.indexOf(subset[index - 1].href) < hrefs.indexOf(item.href));
  assert.ok(ordered(primary), "the bar keeps NAV_ITEMS order");
  assert.ok(ordered(overflow), "so does the sheet");
});

test("a service shop's Operations goes to More, not in front of Ledgers", async () => {
  const mod = await navModule();
  const items = serviceShopItems(mod);
  assert.equal(items.length, 9, "chairs add Operations");

  const { primary, overflow } = mod.mobileNav(items);
  assert.deepEqual(
    primary.map((item) => item.key),
    ["home", "sell", "stock", "ledgers"],
    "the four core taps are named, not taken by position",
  );
  assert.ok(overflow.some((item) => item.key === "operations"), "Operations is one tap deeper");
  assert.equal(primary.length + (overflow.length ? 1 : 0), 5);
});

test("a role with five screens or fewer gets no More tab", async () => {
  const mod = await navModule();

  // A cashier: Sell and Stock, both allowed, nothing else.
  const cashier = mod.visibleNav(
    (permission: string) => permission === "sale.create" || permission === "stock.view",
    () => false,
  );
  assert.deepEqual(cashier.map((item) => item.key), ["sell", "stock"]);
  const cashierNav = mod.mobileNav(cashier);
  assert.equal(cashierNav.overflow.length, 0, "no sheet with nothing in it");
  assert.equal(cashierNav.primary.length, 2);

  // Exactly five is still flat: five fits, six does not.
  const five = ownerItems(mod).slice(0, 5);
  const fiveNav = mod.mobileNav(five);
  assert.equal(fiveNav.primary.length, 5);
  assert.equal(fiveNav.overflow.length, 0);

  // One more, and the fifth slot becomes More.
  const six = ownerItems(mod).slice(0, 6);
  const sixNav = mod.mobileNav(six);
  assert.equal(sixNav.primary.length, 4);
  assert.equal(sixNav.overflow.length, 2, "Growth and Team go behind More");

  // A manager's five screens fit exactly: Sell, Stock, Ledgers, Team, CRM.
  const manager = mod.visibleNav(
    (permission: string) =>
      ["sale.create", "stock.view", "credit.view", "staff.manage", "marketing.manage"].includes(permission),
    () => false,
  );
  assert.equal(manager.length, 5);
  assert.equal(mod.mobileNav(manager).overflow.length, 0, "five screens, five taps, no sheet");

  // Without Home or Ledgers there is no fourth core tab, so the bar fills from
  // the front rather than leaving a gap it has the room to use.
  const noHome = mod.visibleNav(
    (permission: string) =>
      ["sale.create", "stock.view", "credit.view", "staff.manage", "audit.view", "marketing.manage"].includes(permission),
    () => false,
  );
  const noHomeNav = mod.mobileNav(noHome);
  assert.equal(noHome.length, 6);
  assert.deepEqual(noHomeNav.primary.map((item) => item.key), ["sell", "stock", "ledgers", "team"]);
  assert.equal(noHomeNav.overflow.length, 2, "audit and CRM wait in More");
  assert.equal(noHomeNav.primary.length + (noHomeNav.overflow.length ? 1 : 0), 5);
});

test("More lights up on its own screens and only on them", async () => {
  const mod = await navModule();
  const { overflow } = mod.mobileNav(ownerItems(mod));

  for (const path of ["/growth", "/team", "/audit", "/marketing", "/marketing/qr"]) {
    assert.equal(mod.isOverflowActive(overflow, path), true, `${path} keeps More active`);
  }
  for (const path of ["/home", "/sell", "/stock", "/ledgers", "/", "/marketingx"]) {
    assert.equal(mod.isOverflowActive(overflow, path), false, `${path} does not`);
  }
  assert.equal(mod.isOverflowActive([], "/marketing"), false, "a flat bar has no More to light");
});

test("the bar computes its columns instead of hard-coding eight", () => {
  const src = readFileSync(`${ROOT}components/shell/bottom-nav.tsx`, "utf8");
  assert.match(src, /mobileNav\(/, "the split lives in nav-items, shared and tested");
  assert.match(src, /t\("nav\.more"\)/, "the fifth tab is labelled");
  assert.match(src, /isOverflowActive\(overflow, pathname\)/, "More highlights on its screens");
  assert.match(src, /gridTemplateColumns: `repeat\(\$\{Math\.max\(1, primary\.length/, "columns follow the tab count");
  assert.match(
    src,
    /t\(MORE_CARD_DESC\[item\.key\] \?\? item\.descKey\)/,
    "each card explains where it goes, with a fallback for a module with no card line",
  );
  assert.match(src, /grid grid-cols-2 gap-2 p-3/, "the sheet is a 2×2 grid of cards");
  assert.ok(!/truncate px-0\.5/.test(src), "labels get breathing room, not a 2 px squeeze");
});

test("each More card has its own one-line descriptor", async () => {
  const mod = await navModule();
  const { overflow } = mod.mobileNav(ownerItems(mod));
  const carded = overflow.filter((item) => mod.MORE_CARD_DESC[item.key]);
  assert.deepEqual(
    carded.map((item) => item.key),
    ["growth", "team", "audit", "marketing"],
    "the four admin cards carry a line written for the card",
  );
  for (const item of overflow) {
    const key = mod.MORE_CARD_DESC[item.key] ?? item.descKey;
    assert.ok(key, `${item.key} has a descriptor`);
  }
});
