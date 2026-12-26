/**
 * The package/unit selector, pinned.
 *
 * One control, two jobs: a dropdown of the packs a shop buys every week, and a
 * piece count the owner can type over. This script exists because those two jobs
 * pull in opposite directions — a dropdown that cannot be edited strands the shop
 * whose supplier switched from cartons of 100 to cartons of 24, and a free-text
 * field loses the one-tap speed a busy counter needs.
 *
 * What is asserted, and why each one is a real failure:
 *
 *   1. **The presets are the promised six**, in the promised order, each with the
 *      piece count the label claims. A preset whose label says 24 and whose
 *      multiplier is 100 silently receipts the wrong stock.
 *   2. **Both screens use the one editor.** A second hand-rolled `<select>` in
 *      either sheet is how the two screens start disagreeing about what a carton
 *      holds.
 *   3. **The pieces box is a numeric *text* field.** `type="number"` accepts `e`,
 *      `-` and `+` on a phone keypad and reads an empty box as `0`.
 *   4. **Empty and zero are refused before saving** — by `piecesProblem`, the same
 *      predicate the database writer calls.
 *   5. **The cost is package ÷ pieces**, to the shilling: 24,500 / 24 = 1,020.83.
 *   6. **A custom pack is saved on that product's own ladder**, in the intake flow
 *      before the delivery lands — otherwise `baseQty = packs × multiplier` would
 *      land 100 pieces for a carton of 24.
 *   7. **The brand stays a token.** No `#2CA9E1` in a component; sky comes from
 *      `brand`.
 *
 *   npx tsx scripts/check-packs.ts
 */
import fs from "node:fs";
import path from "node:path";

import { PACK_LABELS, PACK_PRESETS, costPerPiece, packName, piecesOf, piecesProblem } from "../lib/inventory/packs";

let failures = 0;
const ok = (label: string, cond: boolean, detail = "") => {
  console.log(`${cond ? "✅" : "❌"} ${label}${detail ? ` — ${detail}` : ""}`);
  if (!cond) failures += 1;
};
const section = (name: string) => console.log(`\n── ${name} ${"─".repeat(Math.max(0, 56 - name.length))}`);

const root = path.resolve(import.meta.dirname ?? process.cwd(), "..");
const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");
const en = JSON.parse(read("locales/en.json")) as Record<string, string>;

section("The presets");

const expected: [string, number][] = [
  ["Single Piece", 1],
  ["6-Pack", 6],
  ["10-Pack", 10],
  ["Dozen", 12],
  ["Crate / Carton", 24],
  ["Carton", 100],
];
ok(
  "six presets, in the order the dropdown shows them",
  PACK_PRESETS.length === expected.length &&
    PACK_PRESETS.every((p, i) => p.label === expected[i][0] && p.pieces === expected[i][1]),
  PACK_PRESETS.map((p) => `${p.label} (${p.pieces})`).join(" · "),
);
ok(
  "every preset is a whole number of pieces, 1 or more",
  PACK_PRESETS.every((p) => Number.isInteger(p.pieces) && p.pieces >= 1 && piecesProblem(p.pieces) === null),
);
ok(
  "each label's stated count is its multiplier",
  PACK_PRESETS.every((p) => {
    const stated = p.label.match(/(\d+)/);
    return stated ? Number(stated[1]) === p.pieces : true;
  }),
);
ok("preset codes are unique", new Set(PACK_PRESETS.map((p) => p.code)).size === PACK_PRESETS.length);

section("The custom labels");

for (const label of ["Carton", "Box", "Crate", "Bale", "Tray", "Packet", "Sack"]) {
  ok(`"${label}" is offered`, (PACK_LABELS as readonly string[]).includes(label));
}

section("One editor, both screens");

const editor = read("features/inventory/pack-editor.tsx");
const productSheet = read("features/inventory/product-sheet.tsx");
const intakeSheet = read("features/inventory/intake-sheet.tsx");

ok("the editor renders a preset dropdown", /<select/.test(editor) && /PACK_PRESETS\.map/.test(editor));
ok("the dropdown carries the custom entry", /pack\.customPack/.test(editor));
ok(
  "Add/Edit Product uses PackEditor",
  /from "\.\/pack-editor"/.test(productSheet) && /<PackEditor/.test(productSheet),
);
ok(
  "the pack editor sits *inside* the stock-cost row, not in a second box",
  /bulk-pack/.test(productSheet) &&
    /prod\.costTitle/.test(productSheet) &&
    productSheet.indexOf("prod.costTitle") < productSheet.indexOf("bulk-pack"),
);
ok(
  "there is only one pack control on that screen",
  (productSheet.match(/<PackEditor/g) ?? []).length === 1,
);
ok(
  "no separate Quick Pack panel survives",
  !/pack\.quick/.test(productSheet) && !/Quick pack/.test(productSheet),
);
ok(
  "the stock-cost row is not a fixed ladder <select>",
  !/value=\{bulkMultiplier\}/.test(productSheet) && !/setBulkMultiplier/.test(productSheet),
);
ok(
  "the pieces in that row drive the arithmetic",
  /const bulkPieces = packPieces\(bulkPack\)/.test(productSheet) &&
    /const bulkMultiplier = bulkPieces > 0 \? bulkPieces : 1/.test(productSheet),
);
ok("Stock Intake uses PackEditor", /from "\.\/pack-editor"/.test(intakeSheet) && /<PackEditor/.test(intakeSheet));
ok(
  "neither screen hand-rolls a second package <select>",
  !/unit_name\} ×/.test(intakeSheet) && !/u\.base_unit_multiplier\} ×/.test(intakeSheet),
);
ok(
  "the pack label is editable in the editor",
  /id=\{`\$\{id\}-label`\}/.test(editor) && /pack\.label/.test(editor),
);
ok("the pack label offers the known names as a datalist", /<datalist/.test(editor) && /PACK_LABELS\.map/.test(editor));

section("Typing the pieces");

ok(
  "the pieces box is the shared numeric field, not its own <input>",
  /import \{ NumericInput \} from "@\/components\/ui\/numeric-input"/.test(editor) &&
    /<NumericInput[\s\S]{0,200}pieces/.test(editor) &&
    !/type="number"[\s\S]{0,200}pieces/.test(editor),
);
ok(
  "digits only are kept while typing",
  /replace\(\/\[\^\\d\]\/g, ""\)/.test(editor) ||
    /sanitizeNumeric/.test(read("components/ui/numeric-input.tsx")),
);
ok(
  "empty and zero are refused with a message, not a silent 1",
  /piecesProblem/.test(editor) && /packError/.test(editor) && /role="alert"/.test(editor),
);
ok(
  "the same predicate guards the database writer",
  /piecesProblem/.test(read("lib/db/catalog.ts")) && /Pieces per pack must be a whole number of 1 or more/.test(read("lib/db/catalog.ts")),
);

section("The arithmetic");

const perPiece = costPerPiece(24_500, 24);
ok("24,500 / 24 = 1,020.83", perPiece.toFixed(2) === "1020.83", perPiece.toFixed(2));
ok('a pack reads back as "Carton (24 pcs)"', packName("Carton", 24) === "Carton (24 pcs)" && piecesOf(packName("Carton", 24)) === 24);
ok(
  "cost per piece is shown live, from the brand token",
  /pack\.costPerPc/.test(editor) && /text-brand/.test(editor),
);
ok(
  "the preview row prints the pack as it will be saved",
  /packName\(value\.label/.test(editor),
);
ok(
  "the selected option itself reads like the pack while typing",
  /currentKey/.test(editor) && /<option value="current">/.test(editor),
);

section("Saving the pack on the product");

const catalog = read("lib/db/catalog.ts");
ok("saveProductPack exists", /export async function saveProductPack/.test(catalog));
ok(
  "it writes to product_units, scoped to one product",
  /db\.product_units[\s\S]{0,40}\.where\("product_id"\)[\s\S]{0,60}\.equals\(input\.productId\)/.test(catalog),
);
ok("it refuses a pack that holds nothing", /problem === "empty"/.test(catalog) || /piecesProblem\(input\.pieces\)/.test(catalog));
ok("it never duplicates an existing size", /base_unit_multiplier === pieces/.test(catalog));
ok("it is audited and queued", /audit_logs/.test(catalog) && /outbox/.test(catalog));

ok(
  "intake saves the pack *before* the delivery lands",
  /saveProductPack\(\{/.test(intakeSheet) &&
    intakeSheet.indexOf("saveProductPack({") < intakeSheet.indexOf("await receiveDelivery({"),
);
ok(
  "the delivery line uses the saved pack's row",
  /unit: savedUnits\.get\(line\.key\) \?\? line\.unit/.test(intakeSheet),
);
ok(
  "intake multiplies packs by the pieces on screen",
  /multiplier: Math\.max\(1, packPieces\(line\.pack\)/.test(intakeSheet),
);
ok(
  "editing the pieces renames the ladder rung in place",
  /packEdit\(/.test(productSheet) && /kind === "rename"/.test(productSheet),
);
ok(
  "a pack the ladder does not hold is added when picked",
  /kind === "add"/.test(productSheet) && /retailForPack\(prev, edit\.pieces/.test(productSheet),
);
ok(
  "nothing hardcodes a 100-piece carton as the default",
  !/packFromPreset\("crate"\)/.test(productSheet) && !/setBulkMultiplier/.test(productSheet),
);

section("Tokens, not hexes");

for (const [file, body] of [
  ["features/inventory/pack-editor.tsx", editor],
  ["features/inventory/product-sheet.tsx", productSheet],
  ["features/inventory/intake-sheet.tsx", intakeSheet],
] as const) {
  const hex = body.match(/#[0-9a-fA-F]{6}\b/g) ?? [];
  ok(`${file} has no hardcoded brand hex`, hex.length === 0, hex.slice(0, 3).join(", "));
}

section("The copy exists");

const used = new Set<string>();
for (const body of [editor, productSheet, intakeSheet]) {
  for (const m of body.matchAll(/\bt\("([a-zA-Z][\w.]*)"\)/g)) used.add(m[1]);
}
const packKeys = [...used].filter((k) => k.startsWith("pack.") || k === "inv.costPerPcs");
ok("the screens ask for pack keys at all", packKeys.length >= 8, `${packKeys.length} keys`);
const missing = packKeys.filter((k) => typeof en[k] !== "string" || en[k].length === 0);
ok(
  "every pack key has English copy",
  missing.length === 0,
  missing.length ? `missing: ${missing.join(", ")}` : "all present",
);

console.log(`\n${failures === 0 ? "✅ packs: all checks passed" : `❌ packs: ${failures} failed`}`);
process.exit(failures === 0 ? 0 : 1);
