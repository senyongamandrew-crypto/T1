/**
 * Category templates — the five shop shapes the UI adapts to.
 *
 * A pharmacy must be asked for a batch number and an expiry date on every
 * intake; a boutique needs size and colour; a hardware shop needs neither, and
 * asking anyway is how a busy shop stops recording stock. The template decides
 * which fields exist, so no screen has to guess from `business.category`.
 *
 * These rows are reference data (no tenant column, readable by every signed-in
 * shop, written only by migration). Anything a *specific* business changes
 * lives in `businesses.settings.presets`.
 */
import type { BusinessCategory, CategoryTemplate } from "@/types/domain";

export const CATEGORY_TEMPLATES: CategoryTemplate[] = [
  {
    code: "general_retail",
    name: "General Retail / Grocery",
    name_lg: "Dduuka ly'ebintu",
    applies_to: ["retail", "food_beverage"],
    fields: {
      expiry_date: false,
      batch_number: false,
      size_color: false,
      fractional_weights: true,
      multi_tier_pricing: true,
    },
    default_units: [
      { unit_name: "Single Piece", base_unit_multiplier: 1 },
      { unit_name: "Half Kg (500g)", base_unit_multiplier: 500 },
      { unit_name: "1 Kg", base_unit_multiplier: 1000 },
    ],
    sort_order: 0,
  },
  {
    code: "pharmacy_agrovet",
    name: "Pharmacy / Agro-Vet",
    name_lg: "Ddagala n'ebirime",
    applies_to: ["pharmacy", "agro_inputs"],
    fields: {
      expiry_date: true,
      batch_number: true,
      size_color: false,
      fractional_weights: false,
      multi_tier_pricing: true,
    },
    default_units: [
      { unit_name: "Single Tablet", base_unit_multiplier: 1 },
      { unit_name: "Strip (10)", base_unit_multiplier: 10 },
      { unit_name: "Box (100)", base_unit_multiplier: 100 },
    ],
    sort_order: 1,
  },
  {
    code: "hardware_building",
    name: "Hardware / Building",
    name_lg: "Eby'okuzimba",
    applies_to: ["hardware"],
    fields: {
      expiry_date: false,
      batch_number: false,
      size_color: true,
      fractional_weights: true,
      multi_tier_pricing: true,
    },
    default_units: [
      { unit_name: "Single Piece", base_unit_multiplier: 1 },
      { unit_name: "Bag", base_unit_multiplier: 1 },
      { unit_name: "Pallet (20 bags)", base_unit_multiplier: 20 },
    ],
    sort_order: 2,
  },
  {
    code: "boutique_apparel",
    name: "Boutique / Apparel",
    name_lg: "Ebiffo n'engoye",
    applies_to: ["boutique"],
    fields: {
      expiry_date: false,
      batch_number: false,
      size_color: true,
      fractional_weights: false,
      multi_tier_pricing: false,
    },
    default_units: [{ unit_name: "Single Piece", base_unit_multiplier: 1 }],
    sort_order: 3,
  },
  {
    code: "wholesale_beverages",
    name: "Wholesale / Beverages",
    name_lg: "Ebintu mu bungi",
    applies_to: ["wholesale"],
    fields: {
      expiry_date: true,
      batch_number: true,
      size_color: false,
      fractional_weights: false,
      multi_tier_pricing: true,
    },
    default_units: [
      { unit_name: "Single Piece", base_unit_multiplier: 1 },
      { unit_name: "Crate (12)", base_unit_multiplier: 12 },
      { unit_name: "Carton (24)", base_unit_multiplier: 24 },
    ],
    sort_order: 4,
  },
];

/** Which template a business category opens with. */
export const TEMPLATE_FOR_CATEGORY: Record<BusinessCategory, CategoryTemplate["code"]> = {
  retail: "general_retail",
  food_beverage: "general_retail",
  pharmacy: "pharmacy_agrovet",
  agro_inputs: "pharmacy_agrovet",
  hardware: "hardware_building",
  boutique: "boutique_apparel",
  wholesale: "wholesale_beverages",
  // Service shapes start from the closest goods template: an agent and a salon
  // both still count consumables, and the module registry decides the rest.
  salon: "general_retail",
  workshop: "general_retail",
  momo_agent: "general_retail",
  hybrid: "general_retail",
};

export function templateFor(code: CategoryTemplate["code"]): CategoryTemplate {
  return CATEGORY_TEMPLATES.find((t) => t.code === code) ?? CATEGORY_TEMPLATES[0];
}

export function templateForCategory(category: BusinessCategory): CategoryTemplate {
  return templateFor(TEMPLATE_FOR_CATEGORY[category]);
}

/**
 * Does this business want a field? A business may override the template in
 * `settings.presets` (a duka that stocks milk turns expiry on), so the answer
 * is template-first, override-second.
 */
export function showsField(
  template: CategoryTemplate,
  presets: Partial<Record<keyof CategoryTemplate["fields"], boolean>> | undefined,
  field: keyof CategoryTemplate["fields"],
): boolean {
  const override = presets?.[field];
  return typeof override === "boolean" ? override : template.fields[field];
}
