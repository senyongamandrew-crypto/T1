/**
 * Starter catalogues — what a shop of each shape opens with.
 *
 * Two kinds of row live here, and the difference matters at the counter:
 *
 *   · **goods** carry a quantity, a shelf row and a batch, so they are deducted
 *     when sold;
 *   · **services** (`service: true`) carry no shelf at all — a haircut, a screen
 *     repair, an airtime top-up. The till sells them without asking stock a
 *     question, which is what lets one shop hold both.
 *
 * Prices are Kampala-plausible opening figures, not a price list: the owner
 * edits them in the first week.
 */
import type { StarterItem } from "./types";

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

/* ------------------------------------------------------- services + hybrids */

const SALON: StarterItem[] = [
  { name: "Braids (knotless)", category: "Hair", unit: "pcs", cost: 8_000, sell: 45_000, emoji: "💇🏾‍♀️", service: true },
  { name: "Wash & blow dry", category: "Hair", unit: "pcs", cost: 3_000, sell: 15_000, emoji: "🧖🏾‍♀️", service: true },
  { name: "Men's fade", category: "Barber", unit: "pcs", cost: 2_000, sell: 10_000, emoji: "💈", service: true },
  { name: "Beard trim", category: "Barber", unit: "pcs", cost: 500, sell: 5_000, emoji: "🪒", service: true },
  { name: "Relaxer kit", category: "Consumables", unit: "pack", cost: 18_000, sell: 25_000, emoji: "🧴", qty: 6 },
  { name: "Shampoo 500ml", category: "Consumables", unit: "pcs", cost: 9_000, sell: 14_000, emoji: "🧼", qty: 10 },
  { name: "Hair oil 250ml", category: "Consumables", unit: "pcs", cost: 7_000, sell: 12_000, emoji: "🫙", qty: 12 },
];

const WORKSHOP: StarterItem[] = [
  { name: "Phone screen replacement", category: "Repairs", unit: "pcs", cost: 90_000, sell: 120_000, emoji: "📱", service: true },
  { name: "Charging port repair", category: "Repairs", unit: "pcs", cost: 15_000, sell: 45_000, emoji: "🔌", service: true },
  { name: "Laptop diagnostics", category: "Repairs", unit: "pcs", cost: 0, sell: 20_000, emoji: "💻", service: true },
  { name: "Software install & setup", category: "Repairs", unit: "pcs", cost: 0, sell: 25_000, emoji: "💾", service: true },
  { name: "Screen protector", category: "Spares", unit: "pcs", cost: 2_000, sell: 8_000, emoji: "🛡️", qty: 20 },
  { name: "USB-C cable", category: "Spares", unit: "pcs", cost: 5_000, sell: 15_000, emoji: "🔗", qty: 15 },
];

const MOMO_AGENT: StarterItem[] = [
  { name: "MTN airtime UGX 1,000", category: "Airtime", unit: "pcs", cost: 1_000, sell: 1_040, emoji: "📲", service: true },
  { name: "Airtel airtime UGX 1,000", category: "Airtime", unit: "pcs", cost: 1_000, sell: 1_040, emoji: "📞", service: true },
  { name: "UMEME token UGX 10,000", category: "Utilities", unit: "pcs", cost: 10_000, sell: 10_200, emoji: "💡", service: true },
  { name: "NWSC water bill payment", category: "Utilities", unit: "pcs", cost: 0, sell: 500, emoji: "🚰", service: true },
  { name: "Cash withdrawal (agent fee)", category: "Float", unit: "pcs", cost: 0, sell: 1_000, emoji: "💸", service: true },
  { name: "Phone accessories", category: "Spares", unit: "pcs", cost: 4_000, sell: 10_000, emoji: "🎧", qty: 8 },
];

/**
 * A hybrid shop starts with nothing to delete. It is the shape for a hardware
 * dealer who also wires houses, or a chemist with a consultation room — the
 * owner builds the catalogue, the modules decide what the counter shows.
 */
const HYBRID: StarterItem[] = [];

export const STARTERS = {
  retail: RETAIL,
  pharmacy: PHARMACY,
  hardware: HARDWARE,
  boutique: BOUTIQUE,
  wholesale: WHOLESALE,
  agro_inputs: AGRO,
  food_beverage: FOOD,
  salon: SALON,
  workshop: WORKSHOP,
  momo_agent: MOMO_AGENT,
  hybrid: HYBRID,
} as const;
