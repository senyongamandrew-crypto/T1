/**
 * Buying in packs, and how an order leaves the shop.
 *
 * Two invariants the shop depends on:
 *
 *   1. **An order is whole packages.** A wholesaler loads sacks and cartons, not
 *      grams. The suggestion tops the shelf up and rounds to the pack being
 *      ordered, and the pack is priced from the weighted average per base unit —
 *      the same number the shelf shows.
 *   2. **No transport lies about itself.** WhatsApp is real, SMS lands on the
 *      handset, and `*284#` is a placeholder shortcode that must stay labelled
 *      as one until an aggregator is connected.
 *
 *   npm test
 */
import test from "node:test";
import assert from "node:assert/strict";

import { packCost, suggestedOrderPacks } from "@/lib/inventory/costing";
import {
  DEMO_GATEWAY_CODE,
  GATEWAY_PLACEHOLDER,
  TRANSPORT_STATUS,
  gatewayRequest,
  smsSegments,
  smsUrl,
  toMsisdn,
  whatsappUrl,
} from "@/lib/inventory/gateway";

test("a pack is the per-base-unit average times its multiplier", () => {
  // Posho averaged at 2.80/g: a 2 kg pack is 5 600, a 50 kg sack is 140 000.
  assert.equal(packCost(2.8, 2_000), 5_600);
  assert.equal(packCost(2.8, 50_000), 140_000);
  // A single piece is its own base unit.
  assert.equal(packCost(3_200, 1), 3_200);
  // Rounding never drifts the other way.
  assert.equal(packCost(2.8333, 2_000), 5_667);
  // A nonsense multiplier still means "one of it".
  assert.equal(packCost(1_000, 0), 1_000);
});

test("an order suggests whole packs, and never zero", () => {
  // 12 kg on the shelf against a 20 kg reorder point: the rule tops up to 40 kg.
  assert.equal(suggestedOrderPacks({ stock: 12_000, reorder: 20_000, packSize: 2_000 }), 14);
  // The same gap in 50 kg sacks is one sack, not a fraction of one.
  assert.equal(suggestedOrderPacks({ stock: 12_000, reorder: 20_000, packSize: 50_000 }), 1);
  // An empty shelf buys twice the reorder point.
  assert.equal(suggestedOrderPacks({ stock: 0, reorder: 20_000, packSize: 2_000 }), 20);
  // A shelf that is already full still buys one pack: it is on the order list.
  assert.equal(suggestedOrderPacks({ stock: 900_000, reorder: 10, packSize: 2_000 }), 1);
  // A partial pack is never suggested as a fraction.
  assert.equal(suggestedOrderPacks({ stock: 39_500, reorder: 20_000, packSize: 2_000 }), 1);
});

test("a Ugandan number becomes a transport-safe MSISDN", () => {
  assert.equal(toMsisdn("0772 334 455"), "256772334455");
  assert.equal(toMsisdn("+256 772 334 455"), "256772334455");
  assert.equal(toMsisdn("256772334455"), "256772334455");
});

const dispatch = {
  poNo: "PO-0007",
  supplierName: "Situku Wholesalers",
  phone: "0772 334 455",
  message: "PURCHASE ORDER PO-0007\n1. Posho 2kg — 3 × Sack 50kg",
  itemCount: 1,
  total: 420_000,
};

test("WhatsApp and SMS carry the identical PO text", () => {
  const wa = whatsappUrl(dispatch);
  const sms = smsUrl(dispatch);
  assert.ok(wa.startsWith("https://wa.me/256772334455?text="), wa);
  assert.ok(sms.startsWith("sms:+256772334455?body="), sms);
  assert.equal(decodeURIComponent(wa.split("?text=")[1]), dispatch.message);
  assert.equal(decodeURIComponent(sms.split("?body=")[1]), dispatch.message);
});

test("SMS length is shown as segments, because the merchant pays per 160", () => {
  assert.equal(smsSegments("short"), 1);
  assert.equal(smsSegments("x".repeat(161)), 2);
  assert.equal(smsSegments("x".repeat(320)), 2);
});

test("the USSD code is a placeholder and the contract says so", () => {
  assert.equal(DEMO_GATEWAY_CODE, "*284#");
  assert.equal(GATEWAY_PLACEHOLDER, true);
  assert.deepEqual(TRANSPORT_STATUS, { whatsapp: "live", sms: "handset", ussd: "placeholder" });
});

test("the gateway payload is what a provider's /ussd endpoint receives", () => {
  const payload = gatewayRequest(dispatch, { sessionId: "sess-1", trail: ["1", "1"] });
  assert.equal(payload.serviceCode, DEMO_GATEWAY_CODE);
  assert.equal(payload.sessionId, "sess-1");
  assert.equal(payload.phoneNumber, "256772334455");
  assert.equal(payload.text, "1*1");
  assert.equal(payload.poNo, "PO-0007");
  assert.equal(payload.total, 420_000);
  assert.equal(payload.placeholder, true);
  assert.equal(payload.message, dispatch.message);
});
