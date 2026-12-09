/**
 * What a business category *does*.
 *
 * The wizard's category picker is not decoration: choosing Pharmacy turns on
 * expiry dates and batch tracking, choosing Boutique turns on size/colour
 * variants, choosing Wholesale turns on bulk-to-unit pricing. The same table
 * drives the starter catalogue, so a new shop is sellable on day one.
 */
import type { BusinessCategory, ProductUnit, VatClass } from "@/types/domain";
import type { TranslationKey } from "@/lib/i18n";
import { BUSINESS_CATEGORIES } from "@/lib/domain";

export type Presets = {
  /** Product carries an expiry date and the stock screen warns before it passes. */
  expiry: boolean;
  /** Stock is received in batches and sold FEFO. */
  batches: boolean;
  /** Products have size / colour options. */
  variants: boolean;
  /** A sack can be bought and a kilo sold, with automatic price conversion. */
  bulk_to_unit: boolean;
};

export type StarterItem = {
  name: string;
  category: string;
  unit: ProductUnit;
  /** Whole shillings. */
  cost: number;
  sell: number;
  emoji: string;
  vat?: VatClass;
  /** Opening quantity at the main branch, so the shop can sell immediately. */
  qty?: number;
};

export type CategoryProfile = {
  code: BusinessCategory;
  labelKey: TranslationKey;
  emoji: string;
  presets: Presets;
  /** Suggested default units for new products in this category. */
  units: ProductUnit[];
  starter: StarterItem[];
};

const RETAIL: StarterItem[] = [
  { name: "Sugar 1kg", category: "Groceries", unit: "kg", cost: 4_600, sell: 5_500, emoji: "🧂", qty: 40 },
  { name: "Rice Super 5kg", category: "Groceries", unit: "pack", cost: 26_000, sell: 31_000, emoji: "🌾", qty: 12 },
  { name: "Cooking oil 1L", category: "Groceries", unit: "litre", cost: 8_200, sell: 10_000, emoji: "🛢️", qty: 24 },
  { name: "Bar soap 800g", category: "Household", unit: "pcs", cost: 4_800, sell: 6_000, emoji: "🧼", qty: 30 },
  { name: "Coca-Cola 500ml", category: "Drinks", unit: "pcs", cost: 1_400, sell: 2_000, emoji: "🥤", qty: 48 },
  { name: "Exercise book 48pg", category: "Stationery", unit: "pcs", cost: 900, sell: 1_500, emoji: "📒", qty: 60 },
  { name: "Salt 500g", category: "Groceries", unit: "pack", cost: 800, sell: 1_200, emoji: "🧴", qty: 36 },
  { name: "Toothpaste 100ml", category: "Household", unit: "pcs", cost: 3_600, sell: 5_000, emoji: "🪥", qty: 20 },
];

const PHARMACY: StarterItem[] = [
  { name: "Panadol 500mg (10 tabs)", category: "Pain relief", unit: "pack", cost: 1_500, sell: 3_000, emoji: "💊", vat: "exempt", qty: 40 },
  { name: "Coartem 24 (adult)", category: "Malaria", unit: "pack", cost: 6_000, sell: 9_000, emoji: "💊", vat: "exempt", qty: 20 },
  { name: "Amoxicillin 500mg", category: "Antibiotics", unit: "pack", cost: 5_000, sell: 8_000, emoji: "💊", vat: "exempt", qty: 18 },
  { name: "ORS sachet", category: "Rehydration", unit: "pcs", cost: 500, sell: 1_000, emoji: "🧂", vat: "exempt", qty: 50 },
  { name: "Surgical gloves (pair)", category: "Consumables", unit: "pack", cost: 1_200, sell: 2_000, emoji: "🧤", vat: "exempt", qty: 30 },
  { name: "Vitamin C 100mg", category: "Supplements", unit: "pack", cost: 2_500, sell: 4_000, emoji: "🍊", vat: "exempt", qty: 24 },
];

const HARDWARE: StarterItem[] = [
  { name: "Iron sheet 28g 3m", category: "Roofing", unit: "pcs", cost: 38_000, sell: 46_000, emoji: "🏗️", qty: 20 },
  { name: "Cement 50kg", category: "Building", unit: "bag", cost: 32_000, sell: 37_000, emoji: "🧱", qty: 40 },
  { name: "Nails 4 inch (kg)", category: "Fasteners", unit: "kg", cost: 6_500, sell: 9_000, emoji: "🔨", qty: 25 },
  { name: "Paint gloss 4L", category: "Finishes", unit: "litre", cost: 42_000, sell: 52_000, emoji: "🎨", qty: 10 },
  { name: "PVC pipe 1/2in 4m", category: "Plumbing", unit: "pcs", cost: 9_000, sell: 13_000, emoji: "🚿", qty: 30 },
  { name: "Padlock 50mm", category: "Security", unit: "pcs", cost: 12_000, sell: 17_000, emoji: "🔒", qty: 15 },
];

const BOUTIQUE: StarterItem[] = [
  { name: "Ladies kitenge dress", category: "Dresses", unit: "pcs", cost: 45_000, sell: 75_000, emoji: "👗", qty: 8 },
  { name: "Men's cotton shirt", category: "Shirts", unit: "pcs", cost: 22_000, sell: 38_000, emoji: "👔", qty: 12 },
  { name: "Ladies handbag", category: "Bags", unit: "pcs", cost: 35_000, sell: 60_000, emoji: "👜", qty: 6 },
  { name: "Sandals (pair)", category: "Shoes", unit: "pcs", cost: 25_000, sell: 45_000, emoji: "👡", qty: 10 },
  { name: "Ankara fabric 6 yards", category: "Fabric", unit: "pcs", cost: 38_000, sell: 58_000, emoji: "🧵", qty: 9 },
  { name: "Men's jeans", category: "Trousers", unit: "pcs", cost: 30_000, sell: 52_000, emoji: "👖", qty: 10 },
];

const WHOLESALE: StarterItem[] = [
  { name: "Sugar 50kg sack", category: "Groceries", unit: "bag", cost: 210_000, sell: 232_000, emoji: "🧂", qty: 15 },
  { name: "Rice 25kg bale", category: "Groceries", unit: "bag", cost: 118_000, sell: 129_000, emoji: "🌾", qty: 12 },
  { name: "Cooking oil 20L jerrycan", category: "Groceries", unit: "litre", cost: 148_000, sell: 162_000, emoji: "🛢️", qty: 10 },
  { name: "Soap carton (12 pcs)", category: "Household", unit: "crate", cost: 52_000, sell: 59_000, emoji: "🧼", qty: 18 },
  { name: "Soda crate (24 btls)", category: "Drinks", unit: "crate", cost: 28_000, sell: 32_000, emoji: "🥤", qty: 20 },
  { name: "Salt bale (20 × 500g)", category: "Groceries", unit: "bag", cost: 14_000, sell: 17_500, emoji: "🧴", qty: 22 },
];

const AGRO: StarterItem[] = [
  { name: "NPK fertiliser 25kg", category: "Fertiliser", unit: "bag", cost: 78_000, sell: 92_000, emoji: "🌱", vat: "exempt", qty: 15 },
  { name: "Urea 25kg", category: "Fertiliser", unit: "bag", cost: 72_000, sell: 86_000, emoji: "🌱", vat: "exempt", qty: 12 },
  { name: "Maize seed 2kg (hybrid)", category: "Seed", unit: "pack", cost: 12_000, sell: 17_000, emoji: "🌽", vat: "exempt", qty: 30 },
  { name: "Pesticide 1L", category: "Crop protection", unit: "litre", cost: 21_000, sell: 28_000, emoji: "🧪", vat: "exempt", qty: 14 },
  { name: "Knapsack sprayer 16L", category: "Equipment", unit: "pcs", cost: 95_000, sell: 125_000, emoji: "🚿", qty: 5 },
  { name: "Bean seed 5kg", category: "Seed", unit: "pack", cost: 22_000, sell: 29_000, emoji: "🫘", vat: "exempt", qty: 20 },
];

const FOOD: StarterItem[] = [
  { name: "Rolex (2 eggs)", category: "Snacks", unit: "pcs", cost: 2_200, sell: 4_000, emoji: "🌯", qty: 40 },
  { name: "Plate of matooke", category: "Meals", unit: "pcs", cost: 3_500, sell: 7_000, emoji: "🍌", qty: 30 },
  { name: "Chicken plate", category: "Meals", unit: "pcs", cost: 9_000, sell: 15_000, emoji: "🍗", qty: 20 },
  { name: "Soda 500ml", category: "Drinks", unit: "pcs", cost: 1_400, sell: 2_500, emoji: "🥤", qty: 48 },
  { name: "Bottled water 500ml", category: "Drinks", unit: "pcs", cost: 700, sell: 1_500, emoji: "💧", qty: 60 },
  { name: "Chapati", category: "Snacks", unit: "pcs", cost: 500, sell: 1_000, emoji: "🫓", qty: 50 },
];

export const CATEGORY_PROFILES: Record<BusinessCategory, CategoryProfile> = {
  retail: {
    code: "retail",
    labelKey: "bizcat.retail",
    emoji: "🏪",
    presets: { expiry: false, batches: false, variants: false, bulk_to_unit: false },
    units: ["pcs", "kg", "pack", "litre", "bag"],
    starter: RETAIL,
  },
  pharmacy: {
    code: "pharmacy",
    labelKey: "bizcat.pharmacy",
    emoji: "💊",
    presets: { expiry: true, batches: true, variants: false, bulk_to_unit: false },
    units: ["pack", "pcs", "box", "tablet"],
    starter: PHARMACY,
  },
  hardware: {
    code: "hardware",
    labelKey: "bizcat.hardware",
    emoji: "🔨",
    presets: { expiry: false, batches: false, variants: false, bulk_to_unit: true },
    units: ["pcs", "kg", "bag", "litre", "roll"],
    starter: HARDWARE,
  },
  boutique: {
    code: "boutique",
    labelKey: "bizcat.boutique",
    emoji: "👗",
    presets: { expiry: false, batches: false, variants: true, bulk_to_unit: false },
    units: ["pcs", "pack"],
    starter: BOUTIQUE,
  },
  wholesale: {
    code: "wholesale",
    labelKey: "bizcat.wholesale",
    emoji: "📦",
    presets: { expiry: false, batches: false, variants: false, bulk_to_unit: true },
    units: ["bag", "crate", "box", "pack", "kg"],
    starter: WHOLESALE,
  },
  agro_inputs: {
    code: "agro_inputs",
    labelKey: "bizcat.agro_inputs",
    emoji: "🌱",
    presets: { expiry: true, batches: true, variants: false, bulk_to_unit: true },
    units: ["bag", "pack", "litre", "kg"],
    starter: AGRO,
  },
  food_beverage: {
    code: "food_beverage",
    labelKey: "bizcat.food_beverage",
    emoji: "🍲",
    presets: { expiry: true, batches: true, variants: false, bulk_to_unit: false },
    units: ["pcs", "pack", "box"],
    starter: FOOD,
  },
};

export const CATEGORY_LIST: CategoryProfile[] = BUSINESS_CATEGORIES.map((c) => CATEGORY_PROFILES[c]);

/** Locale key for a category chip — one place so wizard and settings agree. */
export function categoryLabelKey(code: string): TranslationKey {
  return `bizcat.${code}` as TranslationKey;
}

export function profileOf(category: BusinessCategory | string | null | undefined): CategoryProfile {
  return CATEGORY_PROFILES[(category ?? "retail") as BusinessCategory] ?? CATEGORY_PROFILES.retail;
}

/** Presets for a category, with the owner's overrides merged in. */
export function presetsFor(category: BusinessCategory, settings?: Record<string, unknown>): Presets {
  const base = profileOf(category).presets;
  const override = (settings?.presets ?? {}) as Partial<Presets>;
  return {
    expiry: override.expiry ?? base.expiry,
    batches: override.batches ?? base.batches,
    variants: override.variants ?? base.variants,
    bulk_to_unit: override.bulk_to_unit ?? base.bulk_to_unit,
  };
}
