/**
 * The numeric field, pinned.
 *
 * The report from the counter: "I press backspace to delete 1 and it comes
 * straight back, so I cannot type 4." The cause was never the input element — it
 * was `Math.max(1, Number(value) || 1)` running on every keystroke, which turns
 * the empty string into `1` before the owner has typed the next digit.
 *
 * These tests pin the contract that fixes it:
 *
 *   · what the box may contain while typing (digits, one decimal point),
 *   · that `""` means `null`, not `0` and never `1`,
 *   · that limits are applied only when the owner has finished,
 *   · and that a settled value still lands on a sane number.
 *
 *   npm test        # node --import tsx --test tests/*.test.ts
 */
import test from "node:test";
import assert from "node:assert/strict";

import {
  formatNumeric,
  parseNumericDraft,
  sanitizeNumeric,
  settleNumeric,
} from "../components/ui/numeric-input.tsx";

test("a field can be emptied while typing — that is the whole bug", () => {
  assert.equal(sanitizeNumeric("", 0), "");
  assert.equal(parseNumericDraft(""), null, '"" is nothing, not 0 and not 1');
  assert.equal(parseNumericDraft(" "), null);
  assert.equal(parseNumericDraft("."), null);
  // Typing "4" after deleting "1" reads as 4 — never 14.
  assert.equal(parseNumericDraft("4"), 4);
  assert.equal(parseNumericDraft("24"), 24);
});

test("only digits get in — a phone keypad cannot produce e, -, +", () => {
  assert.equal(sanitizeNumeric("2e3", 0), "23");
  assert.equal(sanitizeNumeric("-4", 0), "4");
  assert.equal(sanitizeNumeric("+12", 0), "12");
  assert.equal(sanitizeNumeric("1 2", 0), "12");
  assert.equal(sanitizeNumeric("٣", 0), "", "non-ASCII digits are not silently mangled");
});

test("a decimal field keeps one point, with the allowed places", () => {
  assert.equal(sanitizeNumeric("2.5", 3), "2.5");
  assert.equal(sanitizeNumeric("2.55555", 2), "2.55");
  assert.equal(sanitizeNumeric("2.5.5", 2), "2.55");
  assert.equal(sanitizeNumeric("2.", 3), "2.");
  assert.equal(sanitizeNumeric(".75", 2), ".75");
  assert.equal(parseNumericDraft(".75"), 0.75);
  // Whole-number fields never accept the point at all.
  assert.equal(sanitizeNumeric("2.5", 0), "25");
});

test("limits apply on finish, not on every keystroke", () => {
  // Blur with an empty box: the fallback, not a surprise 1.
  assert.equal(settleNumeric(null, { min: 1, emptyFallback: 1 }), 1);
  assert.equal(settleNumeric(null, { min: 1 }), null, "no fallback means it stays empty");
  assert.equal(settleNumeric(0, { min: 1 }), 1);
  assert.equal(settleNumeric(400, { min: 1, max: 120 }), 120);
  assert.equal(settleNumeric(24, { min: 1, max: 120 }), 24);
  assert.equal(settleNumeric(4, { min: 0 }), 4);
  // What the owner typed inside the limits is left exactly alone.
  assert.equal(settleNumeric(6, { min: 1, max: 999 }), 6);
});

test("the box shows the committed value, without stray decimals", () => {
  assert.equal(formatNumeric(24), "24");
  assert.equal(formatNumeric(0), "0");
  assert.equal(formatNumeric(null), "");
  assert.equal(formatNumeric(6_250.5, 2), "6250.5");
  assert.equal(formatNumeric(1_020.8333, 2), "1020.83");
  assert.equal(formatNumeric(1_020.8333, 0), "1021");
  assert.equal(formatNumeric(Number.NaN), "");
});

test("the write-off case, start to finish", () => {
  // The box holds 1. Backspace: empty. Type 4: the box reads 4 and the value is 4.
  let draft = sanitizeNumeric("1", 0);
  assert.equal(parseNumericDraft(draft), 1);
  draft = sanitizeNumeric("", 0);
  assert.equal(parseNumericDraft(draft), null);
  draft = sanitizeNumeric("4", 0);
  assert.equal(parseNumericDraft(draft), 4);
  // On blur it settles against the shelf, not before.
  assert.equal(settleNumeric(parseNumericDraft(draft), { min: 1, max: 12, emptyFallback: 1 }), 4);
});

/* -------------------------------------------------------------------------- */
/* The real field, in a real DOM                                               */
/* -------------------------------------------------------------------------- */

/**
 * The unit tests above pin the helpers. This one pins what the shopkeeper
 * actually does, in jsdom: tap the box holding `1`, hold Backspace until it is
 * empty, type `4`, and walk away — the screen must be told `4`, not `14` and not
 * `1` snapping back under their finger.
 */
test("the reported write-off: empty the 1, type 4, and 4 is what survives", async () => {
  const { JSDOM } = await import("jsdom");
  const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", {
    url: "https://hax.local/",
  });
  const globals = globalThis as Record<string, unknown>;
  const install = (key: string, value: unknown) => {
    const previous = Object.getOwnPropertyDescriptor(globals, key);
    Object.defineProperty(globals, key, { value, configurable: true, writable: true });
    return () => {
      if (previous) Object.defineProperty(globals, key, previous);
      else delete globals[key];
    };
  };
  const restore = [
    install("window", dom.window),
    install("document", dom.window.document),
    install("IS_REACT_ACT_ENVIRONMENT", true),
  ];

  try {
    const React = await import("react");
    const { createRoot } = await import("react-dom/client");
    const { act } = React;
    const { NumericInput } = await import("../components/ui/numeric-input.tsx");

    const seen: (number | null)[] = [];
    let committed: number | null | undefined;
    const host = dom.window.document.getElementById("root")!;
    const root = createRoot(host);

    function Harness() {
      const [value, setValue] = React.useState<number | null>(1);
      committed = value;
      return React.createElement(NumericInput, {
        value,
        min: 1,
        emptyFallback: 1,
        "aria-label": "quantity",
        onValueChange: (next: number | null) => {
          seen.push(next);
          setValue(next);
        },
      });
    }

    await act(async () => root.render(React.createElement(Harness)));
    const input = host.querySelector("input")!;

    /* React reads a text field through a value tracker, so a bare
       `input.value = "4"` looks like "nothing changed". Go through the native
       setter, exactly as a keystroke would. */
    const typeInto = async (next: string) => {
      const setter = Object.getOwnPropertyDescriptor(
        dom.window.HTMLInputElement.prototype,
        "value",
      )!.set!;
      await act(async () => {
        setter.call(input, next);
        input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
      });
    };

    assert.equal(input.value, "1", "the field opens on the starting 1");
    assert.equal(input.getAttribute("type"), "text", "no native number field");
    assert.equal(input.getAttribute("inputmode"), "numeric", "the phone opens the number pad");

    // Tap it: everything is selected, so the next keystroke replaces it.
    await act(async () => {
      input.focus();
      input.setSelectionRange(0, input.value.length);
    });
    assert.equal(input.selectionStart, 0);
    assert.equal(input.selectionEnd, input.value.length);

    // Backspace: the box goes empty and stays empty. This is the bug.
    await typeInto("");
    assert.equal(input.value, "", "an emptied box may be empty — no snap back to 1");

    // Type 4.
    await typeInto("4");
    assert.equal(input.value, "4");
    assert.equal(committed, 4, "the screen already knows four");

    // Walk away: 4 is in range, so it stays 4.
    await act(async () => {
      input.dispatchEvent(new dom.window.Event("blur", { bubbles: true }));
    });
    assert.equal(committed, 4);
    assert.ok(seen.includes(null), "clearing reported null while typing, never a forced 1");
    assert.ok(!seen.includes(11) && !seen.includes(14), "no 11/14 ghost of the old digit");

    await act(async () => root.unmount());
    dom.window.close();
  } finally {
    for (const undo of restore.reverse()) undo();
  }
});
