/**
 * The demo shelf's sellable packages.
 *
 * Every product gets at least one unit (its own pack). Six of them carry a
 * realistic tier ladder — a Kikuubo trader sells posho by the sack, the 2 kg
 * pack, the half-kilo and the quarter-kilo out of the same bag, and the price
 * per kilo has to climb as the pack gets smaller.
 *
 * These are seed definitions, not business rules: the conversion helpers in
 * `lib/inventory/units.ts` are what the app depends on.
 */
import type { ProductSeed, UnitSeed } from "./catalog";
import { basePerPackage, baseUnitOf } from "@/lib/inventory/units";
import type { ProductSellingUnit } from "@/types/domain";

export type SeedUnit = UnitSeed & { multiplier: number; isDefault: boolean };

/** "Kabuye Sugar 1kg" → "1 Kg"; "Omo 500g" → "Single Piece". */
function packLabel(p: ProductSeed): string {
  const weightBearing = p.unit === "kg" || p.unit === "g" || p.unit === "litre" || p.unit === "ml";
  const match = weightBearing ? p.name.match(/(\d+(?:\.\d+)?)\s*(kg|g|ml|litre|l)\b/i) : null;
  if (match) {
    const amount = Number(match[1]);
    const unit = match[2].toLowerCase();
    if (unit === "litre" || unit === "l") return `${amount} Litre${amount === 1 ? "" : "s"}`;
    if (unit === "ml") return `${amount} ml`;
    if (unit === "kg") return `${amount} Kg`;
    return `${amount} g`;
  }
  if (p.unit === "bag") return "Bag";
  if (p.unit === "box") return "Box";
  if (p.unit === "crate") return "Crate";
  if (p.unit === "pack") return "Pack";
  if (p.unit === "roll") return "Roll";
  if (p.unit === "tablet") return "Tablet";
  return "Single Piece";
}

/** "Posho (Maize Flour) 2kg" → 2; "Cooking Oil 1L" → 1; no weight → null. */
function packAmount(p: ProductSeed): { amount: number; kind: "kg" | "l" | "g" | "ml" } | null {
  const match = p.name.match(/(\d+(?:\.\d+)?)\s*(kg|g|ml|litre|l)\b/i);
  if (!match) return null;
  const amount = Number(match[1]);
  const raw = match[2].toLowerCase();
  const kind = raw === "litre" || raw === "l" ? "l" : (raw as "kg" | "g" | "ml");
  return Number.isFinite(amount) && amount > 0 ? { amount, kind } : null;
}

/**
 * The product's own pack, as a base-unit multiplier. Sugar sold in 1 kg packs
 * is counted in grams, so its pack is 1 000 base units, not 1; posho sold in
 * 2 kg packs is 2 000.
 */
export function packMultiplier(p: ProductSeed): number {
  const weightBearing = p.unit === "kg" || p.unit === "g" || p.unit === "litre" || p.unit === "ml";
  if (!weightBearing) return basePerPackage(p.unit);
  const amount = packAmount(p);
  if (!amount) return basePerPackage(p.unit);
  if (amount.kind === "kg") return amount.amount * 1000;
  if (amount.kind === "l") return amount.amount * 1000;
  return amount.amount; // g / ml
}

export function seedUnitsFor(p: ProductSeed): SeedUnit[] {
  const pack = packMultiplier(p);
  const primary: SeedUnit = {
    name: packLabel(p),
    nameLg: null,
    multiplier: pack,
    retail: p.sell_price,
    wholesale: p.wholesale_price,
    wholesaleMin: p.wholesale_price ? 5 : null,
    barcode: p.barcode,
    isDefault: true,
  };
  const extras = (p.extra_units ?? []).map((unit) => ({
    ...unit,
    isDefault: unit.isDefault ?? false,
  }));
  return [primary, ...extras];
}

/** The unit the till opens on, and therefore the one stock is seeded against. */
export function defaultSeedUnit(p: ProductSeed): SeedUnit {
  return seedUnitsFor(p).find((u) => u.isDefault) ?? seedUnitsFor(p)[0];
}

/** Stock at Kikuubo Main, expressed in base units. */
export function baseStockFor(p: ProductSeed, packs: number): number {
  return packs * defaultSeedUnit(p).multiplier;
}

export function toProductUnitRows(
  p: ProductSeed,
  businessId: string,
  stamps: { created_at: string; updated_at: string },
): ProductSellingUnit[] {
  return seedUnitsFor(p).map((unit, index) => ({
    id: `pu_${p.id}_${unit.multiplier}`,
    business_id: businessId,
    branch_id: null,
    product_id: p.id,
    unit_name: unit.name,
    unit_name_lg: unit.nameLg ?? null,
    base_unit_multiplier: unit.multiplier,
    retail_price: unit.retail,
    wholesale_price: unit.wholesale ?? null,
    wholesale_min_qty: unit.wholesaleMin ?? null,
    barcode: unit.barcode ?? null,
    is_default_sale_unit: unit.isDefault,
    sort_order: index,
    is_active: true,
    sync_status: "synced",
    version: 1,
    created_at: stamps.created_at,
    updated_at: stamps.updated_at,
    deleted_at: null,
    last_device_id: null,
  }));
}

export function baseUnitForSeed(p: ProductSeed) {
  return baseUnitOf(p.unit);
}
