/**
 * Voice / typed order parser.
 *
 * The cashier says (or types, when the mic is unavailable):
 *
 *   "2 sacks of sugar at 165000"
 *   "3 cokes and 1 kg rice"
 *   "sabuni 5, 2 panadol"
 *
 * and this turns it into cart lines. It is deliberately deterministic: no
 * model, no network, no surprises. If a phrase cannot be matched with
 * confidence the line comes back with `product: null` and the UI asks the
 * cashier to pick — which is far safer at a counter than a wrong guess.
 */
import type { Product } from "@/types/domain";

export type ParsedLine<T extends Product = Product> = {
  /** What the cashier said, kept for the confirmation sheet. */
  raw: string;
  phrase: string;
  quantity: number;
  /** Explicit price spoken ("at 165000"), otherwise the product's shelf price. */
  unitPrice: number | null;
  product: T | null;
  /** 0–1; below 0.55 the UI asks for a manual pick. */
  confidence: number;
};

/**
 * Number words in the languages a Ugandan counter actually hears.
 *
 * The counter is multilingual even when the app is not: a Luganda cashier takes
 * an order from a Swahili-speaking customer and writes the same ticket. Counting
 * words are the one place where shipping ten languages is a few hundred bytes.
 */
const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8,
  nine: 9, ten: 10, eleven: 11, twelve: 12, fifteen: 15, twenty: 20,
  // Luganda / Lusoga
  emu: 1, bbiri: 2, biri: 2, ssatu: 3, satu: 3, nnya: 4, ttaano: 5,
  mukaaga: 6, musanvu: 7, munaana: 8, mwenda: 9, kkumi: 10,
  // Runyankole / Rukiga / Rutooro
  kimwe: 1, kabiri: 2, kashatu: 3, kana: 4, kataano: 5,
  // Swahili
  moja: 1, mbili: 2, tatu: 3, nne: 4, tano: 5, sita: 6, saba: 7, nane: 8,
  tisa: 9, kumi: 10, kuminamoja: 11, kuminambili: 12, ishirini: 20,
  // Acholi
  acel: 1, aryo: 2, adek: 3, aŋwen: 4, abic: 5,
};

/** Department-store words → catalogue words. */
const SYNONYMS: Record<string, string> = {
  coke: "coca",
  cokes: "coca",
  soda: "coca",
  sodas: "coca",
  drink: "coca",
  drinks: "coca",
  cola: "coca",
  sukali: "sugar",
  shuga: "sugar",
  mafuta: "oil",
  unga: "flour",
  mchele: "rice",
  musi: "rice",
  sabuni: "soap",
  dawa: "panadol",
  maji: "water",
  paint: "gloss",
  sheets: "ironsheet",
  mabati: "ironsheet",
  ekintu: "item",
};

const NOISE = new Set([
  "of", "the", "a", "an", "some", "please", "add", "put", "give", "me",
  "bags", "bag", "sacks", "sack", "kgs", "kg", "g", "gms", "gram", "grams",
  "pieces", "piece", "pcs", "pc", "packets", "packet", "packs", "pack",
  "crates", "crate", "bottles", "bottle", "tabs", "tablets", "tablet",
  "litres", "litre", "liters", "liter", "ltr", "bars", "bar", "boxes", "box",
  "sachets", "sachet", "x", "times", "wa", "ya", "za",
]);

const SEPARATOR = /\b(?:and|na|ne|plus|with|pamoja)\b|[,;+]/g;
const PRICE_MARKER = /(?:@|at|for|bei|kwa)\s*([\d,]+(?:\.\d+)?)/;
const SIZE_TOKEN = /\b(\d+(?:\.\d+)?)\s*(kg|g|ml|l|ltr|litre|litres|inch|mm)\b/;

const clean = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}\s.,:;@+-]/gu, " ").replace(/\s+/g, " ").trim();

const toNumber = (raw: string): number => {
  const n = Number(raw.replace(/,/g, ""));
  return Number.isFinite(n) ? n : 0;
};

/**
 * Pulls a quantity off the front, skipping filler ("please add 2 sugar").
 * `explicit` tells the caller whether a number was actually spoken, so a
 * trailing number can be re-read as a quantity when it was not.
 */
function quantities(text: string): { value: number; rest: string; explicit: boolean } {
  const words = text.trim().split(" ");
  let i = 0;
  while (i < words.length && NOISE.has(words[i]) && !NUMBER_WORDS[words[i]]) i += 1;
  const head = words.slice(i).join(" ");
  const prefix = words.slice(0, i).join(" ");

  const m = head.match(/^(\d+(?:[.,]\d+)?)\s*(?:x\s*)?/);
  if (m) {
    return {
      value: toNumber(m[1]),
      rest: `${prefix} ${head.slice(m[0].length)}`.trim(),
      explicit: true,
    };
  }
  const firstWord = head.split(" ")[0];
  const asWord = NUMBER_WORDS[firstWord];
  if (asWord) {
    return {
      value: asWord,
      rest: `${prefix} ${head.split(" ").slice(1).join(" ")}`.trim(),
      explicit: true,
    };
  }
  return { value: 1, rest: text.trim(), explicit: false };
}

function matchProduct<T extends Product>(
  phrase: string,
  products: T[],
): { product: T | null; confidence: number } {
  const tokens = phrase
    .split(" ")
    .map((t) => t.replace(/[^a-z0-9-]/g, ""))
    .filter((t) => t.length > 1 && !NOISE.has(t))
    .map((t) => SYNONYMS[t] ?? t.replace(/s$/, ""));

  if (tokens.length === 0) return { product: null, confidence: 0 };

  const size = phrase.match(SIZE_TOKEN)?.[0]?.replace(/\s+/g, "");

  let best: { product: T; score: number } | null = null;
  for (const p of products) {
    if (!p.is_active) continue;
    const hay = clean(`${p.name} ${p.name_lg ?? ""} ${p.sku} ${p.barcode ?? ""}`);
    const haySize = hay.match(SIZE_TOKEN)?.[0]?.replace(/\s+/g, "");
    let score = 0;
    for (const tok of tokens) {
      if (!tok) continue;
      if (hay.includes(tok)) score += tok.length >= 5 ? 2 : 1.5;
    }
    if (size && haySize && size === haySize) score += 2.5;
    if (score > 0 && (!best || score > best.score)) best = { product: p, score };
  }

  if (!best) return { product: null, confidence: 0 };
  const max = tokens.length * 2 + (size ? 2.5 : 0);
  const confidence = Math.max(0.2, Math.min(1, best.score / Math.max(max, 2)));
  return { product: confidence >= 0.4 ? best.product : null, confidence };
}

export function parseVoiceOrder<T extends Product>(
  transcript: string,
  products: T[],
): ParsedLine<T>[] {
  const text = clean(transcript);
  if (!text) return [];

  return text
    .split(SEPARATOR)
    .map((chunk) => chunk.trim())
    .filter(Boolean)
    .map((chunk) => {
      const raw = chunk;
      let working = chunk;

      let unitPrice: number | null = null;
      const priceHit = working.match(PRICE_MARKER);
      if (priceHit) {
        unitPrice = toNumber(priceHit[1]);
        working = working.replace(priceHit[0], " ");
      }

      const { value, rest, explicit } = quantities(working.trim());
      let quantity = value;
      let phrase = rest;

      // A stray trailing number is a spoken price: "2 sugar 165000".
      if (unitPrice === null) {
        const numbers = [...phrase.matchAll(/\b(\d{3,})\b/g)];
        const last = numbers.at(-1);
        if (last && last.index !== undefined) {
          unitPrice = toNumber(last[1]);
          phrase = phrase.slice(0, last.index) + phrase.slice(last.index + last[0].length);
        }
      }

      // "sabuni 5" — a small trailing number is a quantity, not a price.
      if (!explicit) {
        const trailing = phrase.match(/(\d{1,3})\s*$/);
        if (trailing && trailing.index !== undefined) {
          quantity = toNumber(trailing[1]);
          phrase = phrase.slice(0, trailing.index);
        }
      }

      phrase = phrase
        .replace(SIZE_TOKEN, (m) => m)
        .replace(/\b(\d+(?:[.,]\d+)?)\b/g, " ")
        .replace(/\s+/g, " ")
        .trim();

      const { product, confidence } = matchProduct(phrase, products);

      return {
        raw,
        phrase,
        quantity: quantity > 0 ? quantity : 1,
        unitPrice,
        product,
        confidence,
      } satisfies ParsedLine;
    })
    .filter((line) => line.phrase.length > 0 || line.product !== null);
}
