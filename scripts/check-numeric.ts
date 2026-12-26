/**
 * The number box, pinned.
 *
 * Counters kept reporting the same thing: tap the write-off box, hold Backspace,
 * and the `1` sits there refusing to leave. The cause was never the field's type —
 * it was the handler. `Number(e.target.value) || 1` turns an empty box into `1`
 * before React repaints it, so "delete the 1, type 4" becomes "14", and the shop
 * records fourteen bags of cement as damaged.
 *
 * The fix is one component, `components/ui/numeric-input.tsx`, plus a rule that no
 * screen may clamp inside a keystroke again. What is asserted here:
 *
 *   1. **No `type="number"` anywhere.** Spinner arrows, `e`, `-` and `+` on a
 *      phone keypad, and an empty box silently read as `0` are all the behaviours
 *      that made this field unusable on a till.
 *   2. **No onChange clamps.** No `Math.max(`, `Math.min(`, `|| 0`, `|| 1` inside
 *      an `onChange` body in `features/` or `components/`. Defaults belong on blur.
 *   3. **The shared component keeps its contract** — the draft is a string, focus
 *      selects everything, the keypad is numeric, and the change path does not
 *      clamp.
 *   4. **The reported screen is wired to it** — Record write-off uses the shared
 *      box, with the `−`/`+` steppers, and never coerces while typing.
 *   5. **One control, not two.** Only the shared component may declare a
 *      `type="text"` field with `inputMode="numeric"` — screens import it instead
 *      of hand-rolling another wrapper.
 *   6. **The brand stays a token.** No `#2CA9E1` in the component; sky comes from
 *      `brand`.
 *
 *   npx tsx scripts/check-numeric.ts
 */
import fs from "node:fs";
import path from "node:path";

let failures = 0;
const ok = (label: string, cond: boolean, detail = "") => {
  console.log(`${cond ? "✅" : "❌"} ${label}${detail ? ` — ${detail}` : ""}`);
  if (!cond) failures += 1;
};

const ROOT = process.cwd();
const SCAN_DIRS = ["app", "components", "features"];
const SKIP = new Set(["node_modules", ".next", "out", "dist"]);

function walk(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.(tsx|ts)$/.test(entry.name)) out.push(full);
  }
  return out;
}

const files = SCAN_DIRS.flatMap((dir) => walk(path.join(ROOT, dir)));
const rel = (file: string) => path.relative(ROOT, file);

/* 1 — no native number inputs ---------------------------------------------- */
const numberInputs = files.filter((file) => /type="number"/.test(fs.readFileSync(file, "utf8")));
ok(
  "no <input type=\"number\"> is left in app/, components/ or features/",
  numberInputs.length === 0,
  numberInputs.map(rel).join(", "),
);

/* 2 — no clamping inside a keystroke --------------------------------------- */
const clampers: string[] = [];
for (const file of files) {
  const source = fs.readFileSync(file, "utf8");
  let index = source.indexOf("onChange={");
  while (index !== -1) {
    const start = source.indexOf("{", index) + 1;
    let depth = 1;
    let cursor = start;
    while (cursor < source.length && depth > 0) {
      const char = source[cursor];
      if (char === "{") depth += 1;
      else if (char === "}") depth -= 1;
      cursor += 1;
    }
    const body = source.slice(start, cursor);
    if (/Math\.(max|min)\(|\|\|\s*[01]\b/.test(body)) {
      const line = source.slice(0, index).split("\n").length;
      clampers.push(`${rel(file)}:${line}`);
    }
    index = source.indexOf("onChange={", cursor);
  }
}
ok(
  "no onChange clamps or coerces a number (defaults belong on blur)",
  clampers.length === 0,
  clampers.join(", "),
);

/* 3 — the shared component's contract -------------------------------------- */
const componentPath = path.join(ROOT, "components/ui/numeric-input.tsx");
const component = fs.existsSync(componentPath) ? fs.readFileSync(componentPath, "utf8") : "";
ok("the shared NumericInput exists", component.length > 0, rel(componentPath));
ok("it renders a text field, not a number field", /type="text"/.test(component));
ok('it opens the numeric keypad by default', /inputMode/.test(component) && /numeric/.test(component));
ok("focus selects the whole draft so tapping replaces the old digit", /\.select\(\)/.test(component));
ok(
  "it exports the settle/parse helpers the screens share",
  ["sanitizeNumeric", "parseNumericDraft", "settleNumeric"].every((name) =>
    new RegExp(`export (function|const) ${name}`).test(component),
  ),
);

/* 4 — the reported screen uses it ------------------------------------------ */
const wastagePath = path.join(ROOT, "features/inventory/wastage-sheet.tsx");
const wastage = fs.existsSync(wastagePath) ? fs.readFileSync(wastagePath, "utf8") : "";
ok("Record write-off imports the shared box", /from "@\/components\/ui\/numeric-input"/.test(wastage), rel(wastagePath));
ok("Record write-off offers −/+ steppers", /<NumericInput[\s\S]{0,400}stepper/.test(wastage));
ok(
  "Record write-off no longer coerces the quantity while typing",
  !/onChange=\{[\s\S]{0,200}(Math\.(min|max)\(|\|\|\s*1)/.test(wastage),
);

/* 5 — one control, not a parallel copy ------------------------------------- */
/**
 * Fields that ask for the digit keypad but are not numbers: an IMEI, a TIN, a
 * phone number. Select-all-on-focus would be wrong on them (nobody replaces a
 * whole IMEI by tapping it), and there is nothing to settle with `min`/`max`.
 * They are named here so a *new* hand-rolled numeric box still fails the gate.
 */
const IDENTIFIER_FIELDS = new Set(["features/trade-in/trade-in-sheet.tsx"]);
const handRolled = files.filter((file) => {
  if (file.endsWith(path.join("ui", "numeric-input.tsx"))) return false;
  if (IDENTIFIER_FIELDS.has(rel(file))) return false;
  const source = fs.readFileSync(file, "utf8");
  return /inputMode="(numeric|decimal)"/.test(source) && /<input\b/.test(source);
});
ok(
  "no screen hand-rolls a second numeric field instead of the shared one",
  handRolled.length === 0,
  handRolled.map(rel).join(", "),
);

/* 6 — brand as a token ----------------------------------------------------- */
ok("the component holds no hardcoded brand hex", !/#2CA9E1/i.test(component));

console.log(failures === 0 ? "\nnumeric input gate: all checks passed" : `\nnumeric input gate: ${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
