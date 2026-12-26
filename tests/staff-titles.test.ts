/**
 * What the counter is called, per shop.
 *
 * A duka, a bar, a pharmacy and a salon run the same permission role; only the
 * word on the badge differs. These tests pin the vocabulary — and the promise
 * that whatever the owner picks, the stored role key never changes.
 *
 *   npm test
 */
import test from "node:test";
import assert from "node:assert/strict";

import {
  OPERATOR_ROLE,
  OPERATOR_ROLE_KEY,
  allSuggestedTitles,
  cleanOperatorLabel,
  defaultOperatorLabel,
  isOperator,
  operatorTitleChoices,
  operatorTitleFor,
  resolveOperatorLabel,
  staffOperatorTitle,
} from "../lib/staff/titles";

test("the internal key stays OPERATOR while the label changes per category", () => {
  assert.equal(OPERATOR_ROLE_KEY, "OPERATOR");
  assert.equal(OPERATOR_ROLE, "cashier", "the stored role code is unchanged");
  assert.equal(isOperator("cashier"), true);
  assert.equal(isOperator("owner"), false);
});

test("each listed category gets its best-fit title", () => {
  assert.equal(defaultOperatorLabel({ category: "retail" }), "Cashier");
  assert.equal(defaultOperatorLabel({ category: "wholesale" }), "Sales Clerk");
  assert.equal(defaultOperatorLabel({ category: "hardware" }), "Sales Clerk");
  assert.equal(defaultOperatorLabel({ category: "pharmacy" }), "Dispenser");
  assert.equal(defaultOperatorLabel({ category: "salon" }), "Stylist / Attendant");
  assert.equal(defaultOperatorLabel({ category: "boutique" }), "Sales Attendant");
  assert.equal(defaultOperatorLabel({ category: "food_beverage" }), "Waiter / Server");
});

test("the trade refines the shape: a bar is not a restaurant", () => {
  assert.equal(defaultOperatorLabel({ tradeId: "liquor" }), "Bartender");
  assert.equal(defaultOperatorLabel({ tradeId: "restaurant" }), "Waiter / Server");
  assert.equal(defaultOperatorLabel({ tradeId: "supermarket" }), "Cashier");
  assert.equal(defaultOperatorLabel({ tradeId: "pharmacy" }), "Dispenser");
  // A trade the registry has never heard of falls back to its shape.
  assert.equal(defaultOperatorLabel({ tradeId: "spaceship", category: "pharmacy" }), "Dispenser");
});

test("a fuel forecourt gets a pump attendant, not a cashier", () => {
  assert.equal(defaultOperatorLabel({ tradeId: "fuel_station" }), "Pump Attendant");
  assert.ok(operatorTitleChoices({ category: "retail" }).includes("Pump Attendant"));
});

test("the alternatives offered are the ones the owner would actually use", () => {
  assert.deepEqual(operatorTitleChoices({ tradeId: "liquor" }), [
    "Bartender",
    "Counter Attendant",
    "Server",
  ]);
  assert.deepEqual(operatorTitleChoices({ tradeId: "restaurant" }), [
    "Waiter / Server",
    "Cashier",
    "Counter Staff",
  ]);
  const pharmacy = operatorTitleChoices({ category: "pharmacy" });
  assert.deepEqual(pharmacy, ["Dispenser", "Pharmacy Attendant", "Receptionist"]);
  assert.equal(new Set(pharmacy).size, pharmacy.length, "no duplicated chip");
});

test("a title is stored clean: trimmed, collapsed, 2–24 characters", () => {
  assert.equal(cleanOperatorLabel("  Head   Bartender "), "Head Bartender");
  assert.equal(cleanOperatorLabel("Till\tOperator"), "Till Operator");
  assert.equal(cleanOperatorLabel("A"), null);
  assert.equal(cleanOperatorLabel("   "), null);
  assert.equal(cleanOperatorLabel(null), null);
  assert.equal(cleanOperatorLabel("x".repeat(25)), null);
  assert.equal(cleanOperatorLabel("x".repeat(24)), "x".repeat(24));
});

test("the owner's choice wins until it stops being a valid title", () => {
  assert.equal(resolveOperatorLabel("Head Bartender", { tradeId: "liquor" }), "Head Bartender");
  assert.equal(resolveOperatorLabel("  ", { tradeId: "liquor" }), "Bartender");
  assert.equal(resolveOperatorLabel("Q", { tradeId: "liquor" }), "Bartender");
  assert.equal(resolveOperatorLabel(null, { category: "pharmacy" }), "Dispenser");
});

test("one person may carry a finer job title than the shop's", () => {
  assert.equal(
    staffOperatorTitle({ role: "cashier", job_title: "Head Bartender" }, "Bartender", {
      tradeId: "liquor",
    }),
    "Head Bartender",
  );
  assert.equal(
    staffOperatorTitle({ role: "cashier", job_title: "" }, "Bartender", { tradeId: "liquor" }),
    "Bartender",
  );
  assert.equal(
    staffOperatorTitle({ role: "cashier" }, null, { tradeId: "liquor" }),
    "Bartender",
  );
});

test("a non-operator's title is their own or nothing — never 'Cashier'", () => {
  assert.equal(staffOperatorTitle({ role: "stock_clerk", job_title: "Storekeeper" }, "Cashier", { category: "retail" }), "Storekeeper");
  assert.equal(staffOperatorTitle({ role: "owner" }, "Cashier", { category: "retail" }), "");
});

test("the palette has every suggested word, without duplicates", () => {
  const all = allSuggestedTitles();
  assert.ok(all.includes("Cashier"));
  assert.ok(all.includes("Bartender"));
  assert.ok(all.includes("Dispenser"));
  assert.ok(all.includes("Pump Attendant"));
  assert.equal(new Set(all).size, all.length);
});

test("an unknown category still yields a sensible word, never blank", () => {
  const title = operatorTitleFor({ category: null });
  assert.ok(title.label.length > 1);
});
