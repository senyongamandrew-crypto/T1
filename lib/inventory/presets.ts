/**
 * Unit structure presets — the shape of a product's package ladder before the
 * owner has typed a single price.
 *
 * A duka owner does not think in "base unit multipliers"; they think "I sell
 * this by the matchbox, the ten-pack and the hundred box", or "by the quarter,
 * the half, the kilo and the sack". The presets translate that sentence into
 * the integer ladder `product_units` needs, and suggest a price for each rung
 * from one bulk rate — which the owner then edits.
 *
 * Everything here is pure: no database, no React, no formatting.
 */
import type { ProductUnit } from "@/types/domain";
import { COST_SCALE, baseUnitOf } from "./units";

export type UnitPresetCode =
  | "piece_pack_carton"
  | "weight_quarters"
  | "bottle_crate"
  | "single_piece"
  | "custom";

export type PresetRung = {
  name: string;
  /** Whole number of base units in one of this package. */
  multiplier: number;
  /**
   * Relative price per base unit, small packs costing more than bulk ones.
   * 1 = the bulk rate; 1.25 = a quarter-kilo costs 25% more per gram.
   */
  share: number;
  is_default: boolean;
};

export type UnitPreset = {
  code: UnitPresetCode;
  name: string;
  /** The unit the ladder is counted in — always a base unit, never a pack. */
  base_unit: ProductUnit;
  /** What the owner is buying in: "sacks", "cartons", "pieces". */
  buys_in: string;
  rungs: PresetRung[];
};

export const UNIT_PRESETS: UnitPreset[] = [
  {
    code: "piece_pack_carton",
    name: "Piece → Packet → Carton",
    base_unit: "pcs",
    buys_in: "cartons",
    rungs: [
      { name: "Single Piece", multiplier: 1, share: 1.25, is_default: true },
      { name: "10-Pack", multiplier: 10, share: 1.12, is_default: false },
      { name: "Carton (100 pcs)", multiplier: 100, share: 1, is_default: false },
    ],
  },
  {
    code: "weight_quarters",
    name: "Grams → Quarter → Half → Kg → Sack",
    base_unit: "g",
    buys_in: "sacks",
    rungs: [
      { name: "Quarter Kg (250g)", multiplier: 250, share: 1.25, is_default: false },
      { name: "Half Kg (500g)", multiplier: 500, share: 1.16, is_default: false },
      { name: "1 Kg", multiplier: 1_000, share: 1.08, is_default: true },
      { name: "5 Kg", multiplier: 5_000, share: 1.04, is_default: false },
      { name: "Sack 50kg", multiplier: 50_000, share: 1, is_default: false },
    ],
  },
  {
    code: "bottle_crate",
    name: "Single Bottle → Crate",
    base_unit: "pcs",
    buys_in: "crates",
    rungs: [
      { name: "Single Bottle", multiplier: 1, share: 1.2, is_default: true },
      { name: "Pack of 6", multiplier: 6, share: 1.1, is_default: false },
      { name: "Crate (12)", multiplier: 12, share: 1, is_default: false },
    ],
  },
  {
    code: "single_piece",
    name: "One size only",
    base_unit: "pcs",
    buys_in: "pieces",
    rungs: [{ name: "Single Piece", multiplier: 1, share: 1, is_default: true }],
  },
  {
    code: "custom",
    name: "Custom ladder",
    base_unit: "pcs",
    buys_in: "packages",
    rungs: [{ name: "Single Piece", multiplier: 1, share: 1, is_default: true }],
  },
];

export function presetByCode(code: UnitPresetCode): UnitPreset {
  return UNIT_PRESETS.find((p) => p.code === code) ?? UNIT_PRESETS[UNIT_PRESETS.length - 1];
}

/**
 * The ladder a product starts on. A category template that forbids fractional
 * weights (pharmacy, beverages) must not be offered a quarter-kilo rung, so the
 * preset is filtered rather than silently ignored.
 */
export function rungsFor(preset: UnitPreset, allowFragments: boolean): PresetRung[] {
  if (allowFragments || preset.base_unit === "pcs") return preset.rungs;
  const kept = preset.rungs.filter((r) => r.multiplier >= 1_000);
  return kept.length > 0 ? kept : preset.rungs;
}

/**
 * A suggested retail price for one rung, from what a base unit cost in the
 * delivery and the margin the owner wants.
 *
 *   baseCostMicros 36 000 (3.60 a gram) · half-kilo · 20% margin · share 1.16
 *   → 3.60 × 500 × 1.16 / 0.80 = UGX 2 610
 *
 * The suggested price is a starting point, never a rule: the owner types over
 * it and the margin table below the ladder updates.
 */
export function suggestedPrice(
  baseCostMicros: number,
  rung: { multiplier: number; share: number },
  marginTargetPct: number,
): number {
  if (!Number.isFinite(baseCostMicros) || baseCostMicros <= 0) return 0;
  if (rung.multiplier <= 0) return 0;
  const share = rung.share > 0 ? rung.share : 1;
  const margin = Math.min(90, Math.max(0, marginTargetPct)) / 100;
  const cost = (baseCostMicros * rung.multiplier * share) / COST_SCALE;
  if (margin >= 1) return Math.ceil(cost);
  const price = cost / (1 - margin);
  // Round up to something a shop would actually say out loud.
  return roundToFriendly(price);
}

/** 2 601 → 2 700; 16 240 → 16 500; 84 000 → 84 000. */
export function roundToFriendly(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  if (value < 1_000) return Math.ceil(value / 50) * 50;
  if (value < 10_000) return Math.ceil(value / 100) * 100;
  if (value < 100_000) return Math.ceil(value / 500) * 500;
  return Math.ceil(value / 1_000) * 1_000;
}

/**
 * Which preset best fits a product the shop already has. Used when editing, so
 * the builder opens on the ladder the product is already sold on instead of
 * proposing to flatten it.
 */
export function presetForUnit(unit: ProductUnit): UnitPresetCode {
  const base = baseUnitOf(unit);
  if (base === "g" || base === "ml") return "weight_quarters";
  return "piece_pack_carton";
}

/** "Sack 50kg" on a product counted in grams → 50 000. */
export function multiplierOfLabel(label: string, base: ProductUnit): number | null {
  const text = label.toLowerCase();
  const sack = text.match(/(\d+(?:\.\d+)?)\s*kg/);
  if (sack) return Math.round(Number(sack[1]) * (base === "g" ? 1_000 : 1));
  const grams = text.match(/(\d+)\s*g\b/);
  if (grams) return Number(grams[1]);
  const carton = text.match(/\((\d+)\s*(?:pcs|pieces|bottles|tablets)?\)/);
  if (carton) return Number(carton[1]);
  return null;
}
