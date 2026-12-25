/**
 * The logo picker's rules, pinned without a browser.
 *
 * The canvas half of `lib/media/logo.ts` needs a DOM, but the decisions that
 * matter — what counts as an image, how big a source may be, which toast a
 * refusal shows — are pure, and they are what protects a 1 GB phone from a 6 MB
 * decode and the business row from an original camera file.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import {
  LOGO_EMOJI_CHOICES,
  LOGO_QUALITY,
  LOGO_TARGET_PX,
  MAX_LOGO_SOURCE_BYTES,
  logoProblemKey,
  logoProblemOf,
} from "../lib/media/logo";

const MB = 1024 * 1024;

test("a photo from a phone camera is accepted", () => {
  assert.equal(logoProblemOf({ type: "image/jpeg", size: 5 * MB }), null);
  assert.equal(logoProblemOf({ type: "image/png", size: 240 * 1024 }), null);
  assert.equal(logoProblemOf({ type: "image/webp", size: 1024 }), null);
});

test("a file that is not an image is refused before any decode", () => {
  assert.equal(logoProblemOf({ type: "application/pdf", size: 20 * 1024 }), "type");
  assert.equal(logoProblemOf({ type: "video/mp4", size: 20 * 1024 }), "type");
  assert.equal(logoProblemOf({ type: "", size: 20 * 1024 }), "type");
});

test("an empty or oversized file is refused as a size problem", () => {
  assert.equal(logoProblemOf({ type: "image/png", size: 0 }), "size");
  assert.equal(logoProblemOf({ type: "image/png", size: MAX_LOGO_SOURCE_BYTES + 1 }), "size");
  assert.equal(logoProblemOf({ type: "image/png", size: MAX_LOGO_SOURCE_BYTES }), null);
});

test("the source ceiling is generous enough for a real camera, small enough to decode", () => {
  assert.ok(MAX_LOGO_SOURCE_BYTES >= 4 * MB, "a 4 MB photo must pass");
  assert.ok(MAX_LOGO_SOURCE_BYTES <= 16 * MB, "a 40 MB file must not be decoded on a phone");
});

test("the stored picture is a small square, not a shrunk banner", () => {
  assert.ok(LOGO_TARGET_PX >= 128 && LOGO_TARGET_PX <= 512, `${LOGO_TARGET_PX}px`);
  assert.ok(LOGO_QUALITY > 0.5 && LOGO_QUALITY <= 0.95, `${LOGO_QUALITY}`);
  // At 256 px and 0.82 a JPEG lands in the tens of kilobytes, which is what keeps
  // the business row (and every sync payload that carries it) small.
  assert.ok(LOGO_TARGET_PX * LOGO_TARGET_PX * 3 < 400_000);
});

test("the symbol row offers distinct, real symbols", () => {
  assert.ok(LOGO_EMOJI_CHOICES.length >= 8);
  assert.equal(new Set(LOGO_EMOJI_CHOICES).size, LOGO_EMOJI_CHOICES.length);
  assert.ok(LOGO_EMOJI_CHOICES.every((symbol) => symbol.trim().length > 0));
});

test("every refusal maps to a message that exists in both translated packs", () => {
  const en = JSON.parse(fs.readFileSync(path.join(process.cwd(), "locales/en.json"), "utf8"));
  const lg = JSON.parse(fs.readFileSync(path.join(process.cwd(), "locales/lg.json"), "utf8"));
  for (const code of ["type", "size", "read"] as const) {
    const key = logoProblemKey(code);
    assert.ok(Object.hasOwn(en, key), `en is missing ${key}`);
    assert.ok(Object.hasOwn(lg, key), `lg is missing ${key}`);
  }
  assert.equal(logoProblemKey("type"), "err.logoNotImage");
  assert.equal(logoProblemKey("size"), "err.logoTooBig");
  assert.equal(logoProblemKey("read"), "err.logoTooBig");
});
