/**
 * Local commerce, kept honest: rails, references, money precision, queue order
 * and landed deliveries.
 *
 * The requirements this pins are the ones that fail silently and cost real money:
 *
 *   1. **A rail exists everywhere or nowhere.** `bank_transfer` must be in the
 *      union, the label maps, the receipt path, the SQL enum and the pickers —
 *      a rail that is missing from one map is a payment the shop cannot record.
 *   2. **Money precision is used where it matters.** Whole-shilling totals go
 *      through `ugx()`; unit costs go through `ugxExact`/`ugxPerUnit`. Rounding a
 *      per-gram cost to the shilling is a 10% error on a sack.
 *   3. **The queue cannot reorder itself.** `drainQueue` holds an entity's later
 *      ops behind a failure, and a retry has a clock.
 *   4. **A delivery adds up.** Transport is allocated by a pure function whose
 *      shares sum to the cost; receiving on account writes no expense; paying
 *      writes one.
 *   5. **Storage matches.** Dexie v10 has `supplier_invoices`, and the SQL has
 *      the table, the enum value and the partial-receipt status.
 *
 *   npx tsx scripts/check-local.ts
 */
import fs from "node:fs";
import path from "node:path";
import { PAYMENT_METHODS, PAYMENT_LABEL_KEY, PAYMENT_SHORT_KEY, PAYMENT_RAIL_KEY, PAYMENT_META, REFERENCED_METHODS } from "../lib/domain";
import { allocateTransport, landedCostPerPackage } from "../lib/inventory/landed";

let failures = 0;
const ok = (label: string, cond: boolean, detail = "") => {
  console.log(`${cond ? "✅" : "❌"} ${label}${detail ? ` — ${detail}` : ""}`);
  if (!cond) failures += 1;
};
const section = (name: string) => console.log(`\n── ${name} ${"─".repeat(Math.max(0, 56 - name.length))}`);
const read = (file: string) => fs.readFileSync(path.join(process.cwd(), file), "utf8");
const en = JSON.parse(read("locales/en.json")) as Record<string, string>;
const lg = JSON.parse(read("locales/lg.json")) as Record<string, string>;

section("Every rail is complete");
ok("the five local rails are declared", PAYMENT_METHODS.length >= 6, PAYMENT_METHODS.join(", "));
ok(
  "cash, both wallets, a bank and a tab",
  ["cash", "mtn_momo", "airtel_money", "bank_transfer", "credit"].every((m) =>
    (PAYMENT_METHODS as readonly string[]).includes(m),
  ),
);
ok(
  "every rail has a label, a short code and a rail name in both packs",
  PAYMENT_METHODS.every(
    (m) =>
      en[PAYMENT_LABEL_KEY[m]] &&
      en[PAYMENT_SHORT_KEY[m]] &&
      en[PAYMENT_RAIL_KEY[m]] &&
      lg[PAYMENT_LABEL_KEY[m]] &&
      lg[PAYMENT_SHORT_KEY[m]] &&
      lg[PAYMENT_RAIL_KEY[m]],
  ),
);
ok("every rail has a tone, and the chip knows it", PAYMENT_METHODS.every((m) => Boolean(PAYMENT_META[m]?.tone)));
{
  const chip = read("components/shared/bits.tsx");
  ok("the payment chip renders every tone", ["mtn", "airtel", "cash", "bank", "credit", "escrow"].every((tone) => new RegExp(`\\n\\s*${tone}: "`).test(chip)));
  const css = read("app/globals.css");
  const tw = read("tailwind.config.ts");
  ok("the bank tone has a colour in both themes", (css.match(/--bank:/g) ?? []).length >= 2 && /bank: "hsl\(var\(--bank\)\)"/.test(tw));
}
ok(
  "references are only expected where a third party holds the money",
  REFERENCED_METHODS.join(",") === "mtn_momo,airtel_money,bank_transfer",
);
ok("the SQL enum gains the bank rail", /alter type payment_method add value if not exists 'bank_transfer'/.test(read("supabase/migrations/0013_local_commerce.sql")));
{
  const checkout = read("features/pos/checkout-dialog.tsx");
  ok("the till offers every rail", ["cash", "mtn_momo", "airtel_money", "bank_transfer", "credit"].every((m) => checkout.includes(`method: "${m}"`)));
  ok("…and asks for a reference on the rails that need one", /needsReference\(method\)/.test(checkout));
  ok("a duplicate reference is refused, not banked twice", /code === "reference"/.test(checkout) && /already used on an earlier sale/.test(read("lib/db/pos.ts")));
  ok("the receipt prints the reference", read("lib/pos/receipt.ts").includes('t("receipt.ref")'));
}

section("Money is formatted for the job it does");
{
  const format = read("lib/format.ts");
  ok("whole shillings never print decimals", /export function ugx\([\s\S]{0,200}enUG\.format\(Math\.round/.test(format));
  ok("unit costs keep their precision", /export function ugxExact/.test(format) && /export function ugxPerUnit/.test(format));
  ok("money typed by hand is parsed, not guessed", /export function parseUgx/.test(format));
  ok("fractional quantities have their own formatter", /export function formatQty/.test(format));
  ok(
    "the shelf shows cost per base unit exactly",
    /ugxPerUnit\(row\.avg_cost, row\.product\.base_unit\)/.test(read("features/inventory/stock-screen.tsx")),
  );
  ok("no receipt total goes through the precise formatter", !read("lib/pos/receipt.ts").includes("ugxExact("));
}

section("The queue replays in order, with a clock");
{
  const sync = read("lib/db/sync.ts");
  ok("a failed op is held back, not skipped", /const held = new Set<string>\(\)/.test(sync) && /held\.add\(op\.entity\)/.test(sync));
  ok("…and its entity's later ops wait", /if \(held\.has\(op\.entity\)\)/.test(sync));
  ok("retries back off exponentially with a cap", /export function backoffMs/.test(sync) && /const cap = 10 \* 60_000/.test(sync));
  ok("a dropped connection leaves the op queued", /status: giveUp \? "failed" : "pending"/.test(sync));
  ok("an op that keeps failing is parked for a human", /MAX_AUTO_ATTEMPTS/.test(sync));
  ok("the summary reports what waited and why", /blocked: number/.test(sync) && /waiting: number/.test(sync));
  ok("rows carry a retry time", /next_attempt_at\?: string \| null/.test(read("types/domain.ts")));
}

section("Deliveries add up");
{
  const lines = [
    { total: 1_400_000, quantity: 20 },
    { total: 620_000, quantity: 10 },
    { total: 120_000, quantity: 4 },
  ];
  for (const basis of ["value", "quantity", "manual"] as const) {
    const { shares } = allocateTransport(lines, 80_000, basis);
    ok(`${basis}: shares sum to the transport to the shilling`, shares.reduce((a, b) => a + b, 0) === 80_000, shares.join(" + "));
  }
  ok("no transport produces no shares", allocateTransport(lines, 0, "value").shares.every((s) => s === 0));
  ok("landed cost includes the share", landedCostPerPackage(1_000_000, 50_000, 10) === 105_000);

  const purchasing = read("lib/db/purchasing.ts");
  ok("receiving on account writes no expense", /paid: Boolean\(input\.paid\)/.test(purchasing));
  ok("paying a supplier writes an expense AND a payment", /await db\.expenses\.put\(expense\)/.test(purchasing) && /await db\.payments\.put\(payment\)/.test(purchasing));
  ok("a part payment is the normal case", /status: statusFor\(invoice\.total, amountPaid\)/.test(purchasing));
  ok("overpaying is refused", /code: "invalid" \| "permission" \| "closed" \| "overpay" \| "order"/.test(purchasing));
  ok("partial deliveries keep the order open", /partially_received/.test(purchasing) && /fullyDelivered/.test(purchasing));
  ok("the intake sheet offers transport and terms", read("features/inventory/intake-sheet.tsx").includes("receiveDelivery("));
  ok("payables have a screen", read("features/ledgers/supplier-tab.tsx").includes("recordSupplierPayment("));
  ok("and a tab in the ledgers", read("features/ledgers/ledgers-screen.tsx").includes("<SupplierTab />"));
}

section("Handover is recorded");
{
  const pos = read("lib/db/pos.ts");
  ok("a sale says pickup or delivery", /fulfilment: input\.fulfilment \?\? "pickup"/.test(pos));
  ok("a delivery names who carried it", /delivered_by: input\.fulfilment === "delivery"/.test(pos));
  ok("the receipt prints the delivery line", read("lib/pos/receipt.ts").includes('t("receipt.delivery")'));
  ok("the till asks the question once", read("features/pos/checkout-dialog.tsx").includes('t("pos.pickup")'));
}

section("Storage matches the domain");
{
  const schema = read("lib/db/schema.ts");
  // Version-agnostic: the store must exist and keep its shape, whatever version
  // the schema has since moved on to.
  ok("Dexie declares supplier invoices", /supplier_invoices:\s*\n?\s*"id, business_id/.test(schema));
  // Read the snapshot, not a regex: the point is that v9 does not contain the
  // v10 store, so an old phone is upgraded exactly once.
  const v9Block = schema.slice(schema.indexOf("export const STORES_V9"), schema.indexOf("export const STORES_V10"));
  ok(
    "the v9 snapshot did not grow the new store",
    v9Block.includes('store !== "supplier_invoices"'),
    v9Block.split("\n").filter((l) => l.includes("filter")).join(" "),
  );
  ok("v10 is registered", /this\.version\(10\)\.stores\(STORES_V10\)/.test(read("lib/db/index.ts")));
  // v11 arrived with the tax module. The v10 snapshot must not grow its stores,
  // or a phone on v10 would be handed them a version early.
  const v10Block = schema.slice(schema.indexOf("export const STORES_V10"), schema.indexOf("export const STORES_V11"));
  ok(
    "the v10 snapshot stays frozen at v10",
    v10Block.includes('store !== "tax_rules"') && v10Block.includes('store !== "tax_postings"'),
  );
  ok("the SQL has the payables table", /create table if not exists supplier_invoices/.test(read("supabase/migrations/0013_local_commerce.sql")));
  ok(
    "…with a tenant policy and a balance guard",
    /enable row level security/.test(read("supabase/migrations/0013_local_commerce.sql")) &&
      /paid_never_exceeds_total/.test(read("supabase/migrations/0013_local_commerce.sql")),
  );
}

section("The tests for all of this exist");
{
  const tests = read("tests/local-commerce.test.ts");
  for (const name of [
    "whole shillings stay whole",
    "references are stored",
    "children never overtake",
    "transport lands in the batch cost",
  ]) {
    ok(`covers: ${name}`, tests.includes(name));
  }
}

console.log(
  `\n${failures === 0 ? "✅ local commerce OK" : `❌ ${failures} failure${failures === 1 ? "" : "s"}`} — ` +
    `${PAYMENT_METHODS.length} rails · ${REFERENCED_METHODS.length} with references · queue holds order · transport lands`,
);
if (failures > 0) process.exitCode = 1;
