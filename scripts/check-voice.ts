/**
 * Voice / typed order parser tests, run against the real catalogue.
 *
 * The parser is the risky part of voice entry: a wrong match at a counter
 * means a wrong price on a receipt. These cases pin down the behaviour that
 * matters and prove that an unknown phrase fails loudly instead of guessing.
 */
import { buildSeed } from "@/lib/db/seed/build";
import { parseVoiceOrder } from "@/lib/pos/parse-voice";

const products = buildSeed(new Date()).products;

let failures = 0;
const ok = (label: string, cond: boolean, detail = "") => {
  console.log(`${cond ? "✅" : "❌"} ${label}${detail ? ` — ${detail}` : ""}`);
  if (!cond) failures += 1;
};

type Case = {
  said: string;
  expect: { name: string; qty: number; price?: number }[];
};

const cases: Case[] = [
  {
    said: "2 sacks of sugar at 165000",
    expect: [{ name: "Kabuye Sugar 1kg", qty: 2, price: 165000 }],
  },
  {
    said: "3 cokes and 1 kg rice",
    expect: [
      { name: "Coca-Cola 300ml (crate 24)", qty: 3 },
      { name: "Super Konson Rice 5kg", qty: 1 },
    ],
  },
  {
    said: "sabuni 5, 2 panadol",
    expect: [
      { name: "Lux Bar Soap 100g", qty: 5 },
      { name: "Panadol 500mg (10 tabs)", qty: 2 },
    ],
  },
  {
    said: "cement bei 35000",
    expect: [{ name: "Hima Cement 50kg", qty: 1, price: 35000 }],
  },
  {
    said: "two bottles of oil",
    expect: [{ name: "Mukwano Cooking Oil 1L", qty: 2 }],
  },
  {
    said: "10 matchbox",
    expect: [{ name: "Matchbox (pack of 10)", qty: 10 }],
  },
];

for (const c of cases) {
  const lines = parseVoiceOrder(c.said, products);
  const label = `"${c.said}"`;
  ok(`${label} → ${lines.length} line(s)`, lines.length === c.expect.length, `${lines.length}`);

  c.expect.forEach((want, i) => {
    const got = lines[i];
    if (!got) {
      ok(`${label} [${i}] parsed`, false);
      return;
    }
    ok(
      `${label} [${i}] → ${want.name}`,
      got.product?.name === want.name,
      got.product?.name ?? `no match for “${got.phrase}”`,
    );
    ok(`${label} [${i}] qty ${want.qty}`, got.quantity === want.qty, String(got.quantity));
    if (want.price) {
      ok(`${label} [${i}] price ${want.price}`, got.unitPrice === want.price, String(got.unitPrice));
    }
  });
}

// Failure modes -----------------------------------------------------------
const unknown = parseVoiceOrder("a helicopter spare part", products);
ok(
  "unknown phrase does not guess a product",
  unknown.length === 1 && unknown[0].product === null,
  unknown[0]?.product?.name ?? "null",
);

const empty = parseVoiceOrder("   ", products);
ok("empty transcript produces nothing", empty.length === 0);

const noisy = parseVoiceOrder("please add 2 sugar", products);
ok(
  "polite filler words are ignored",
  noisy[0]?.product?.name === "Kabuye Sugar 1kg" && noisy[0].quantity === 2,
  `${noisy[0]?.product?.name} × ${noisy[0]?.quantity}`,
);

const lumpSum = parseVoiceOrder("3 kakira 10000", products);
ok(
  "spoken price without a marker is honoured",
  lumpSum[0]?.product?.name === "Kakira Sugar 2kg" && lumpSum[0].unitPrice === 10000,
  `${lumpSum[0]?.unitPrice}`,
);

const sized = parseVoiceOrder("1 rice 5kg", products);
ok(
  "size token picks the right pack",
  sized[0]?.product?.name === "Super Konson Rice 5kg",
  sized[0]?.product?.name,
);

console.log(failures === 0 ? "\n✅ voice parser OK" : `\n❌ ${failures} failure(s)`);
process.exit(failures === 0 ? 0 : 1);
