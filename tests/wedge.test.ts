/**
 * The laser gun, pinned.
 *
 * A USB or Bluetooth scanner is a keyboard that types a whole label in a few
 * milliseconds and presses Enter. The cashier is not looking at the phone, so
 * the app has to decide — from keystrokes alone — whether a burst was a label
 * or a person. These tests pin that decision: fast enough, long enough, ended in
 * Enter, and never glued across a pause.
 *
 *   npm test
 */
import test from "node:test";
import assert from "node:assert/strict";

import { EMPTY_WEDGE, looksScanned, pushWedgeKey, type WedgeState } from "../lib/scan/wedge";

/** Type a whole label the way a gun does: one key every few milliseconds. */
function gunType(code: string, start = 1_000, gap = 5): { state: WedgeState; code: string | null } {
  let state: WedgeState = EMPTY_WEDGE;
  let at = start;
  for (const ch of code) {
    const step = pushWedgeKey(state, ch, at);
    state = step.state;
    at += gap;
  }
  return pushWedgeKey(state, "Enter", at);
}

test("a gun's burst becomes a barcode on Enter", () => {
  const result = gunType("6001234500011");
  assert.equal(result.code, "6001234500011");
  assert.equal(result.state.buffer, "");
});

test("leading zeros are part of the label, not a number to lose", () => {
  assert.equal(gunType("0012345678905").code, "0012345678905");
});

test("an EAN-8 is a label; two stray digits are not", () => {
  assert.equal(gunType("12345678").code, "12345678");
  let state: WedgeState = pushWedgeKey(EMPTY_WEDGE, "1", 100).state;
  state = pushWedgeKey(state, "2", 110).state;
  assert.equal(pushWedgeKey(state, "Enter", 120).code, null);
});

test("a pause breaks the burst — two separate taps never glue into one label", () => {
  let state = pushWedgeKey(EMPTY_WEDGE, "6", 100).state;
  state = pushWedgeKey(state, "0", 110).state;
  // The person looked away for a third of a second.
  state = pushWedgeKey(state, "0", 430).state;
  assert.equal(state.buffer, "0");
  assert.equal(pushWedgeKey(state, "Enter", 440).code, null);
});

test("modifier keys are ignored instead of sitting inside the label", () => {
  let state = pushWedgeKey(EMPTY_WEDGE, "6", 100).state;
  state = pushWedgeKey(state, "Shift", 105).state;
  state = pushWedgeKey(state, "ArrowLeft", 106).state;
  state = pushWedgeKey(state, "0", 110).state;
  assert.equal(state.buffer, "60");
});

test("a space means a hand brushed the counter — the burst starts again", () => {
  let state = pushWedgeKey(EMPTY_WEDGE, "600", 100).state;
  const spaced = pushWedgeKey(state, " ", 110);
  assert.equal(spaced.state.buffer, "");
  assert.equal(spaced.code, null);
});

test("Escape clears whatever was half-typed", () => {
  const state = pushWedgeKey(EMPTY_WEDGE, "6001234", 100).state;
  const escaped = pushWedgeKey(state, "Escape", 110);
  assert.equal(escaped.state.buffer, "");
  assert.equal(escaped.code, null);
});

test("a runaway buffer is dropped rather than becoming an absurd barcode", () => {
  let state: WedgeState = EMPTY_WEDGE;
  for (let i = 0; i < 129; i += 1) state = pushWedgeKey(state, "1", 100 + i).state;
  assert.equal(state.buffer, "");
});

test("looksScanned is the same threshold the flush uses", () => {
  assert.equal(looksScanned({ buffer: "12345", lastAt: 1 }), false);
  assert.equal(looksScanned({ buffer: "123456", lastAt: 1 }), true);
  assert.equal(looksScanned({ buffer: "12345", lastAt: 1 }, { minLength: 5 }), true);
});

test("the gap is configurable for a slow Bluetooth gun", () => {
  let state: WedgeState = EMPTY_WEDGE;
  let at = 0;
  for (const ch of "600123") {
    state = pushWedgeKey(state, ch, at, { maxGapMs: 300 }).state;
    at += 250;
  }
  assert.equal(state.buffer, "600123");
  // The same burst against the default 90 ms window would be six bursts.
  assert.equal(pushWedgeKey(state, "Enter", at, { maxGapMs: 300 }).code, "600123");
});
