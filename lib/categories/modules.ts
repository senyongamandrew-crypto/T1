/**
 * The feature modules a shop can be made of.
 *
 * A category used to mean four booleans (expiry, batches, variants,
 * bulk-to-unit) and a starter catalogue. That was enough for a kiosk and nowhere
 * near enough for a salon that sells braids *and* hair oil, a workshop holding a
 * customer's phone for a week, or an agent whose whole business is the float in
 * the till.
 *
 * A module is the unit of "this shop has this shape of work". It decides what
 * the interface shows — never what the data may hold — so switching one off
 * hides a panel, it does not delete a row. That is what makes a hybrid business
 * (goods + services) safe: the storage stays one schema, the counter sees only
 * the modules it uses.
 *
 * Modules are referenced from `lib/categories/registry.ts` in two strengths:
 *   · **essential** — the category cannot work without it (a workshop without
 *     service tickets is a shop with no way to record a repair);
 *   · **add-on** — the owner may switch it on for their own trade.
 * Both end up in `BusinessSettings.addons` (essentials are re-derived on read, so
 * a category change can never leave a shop without the module it needs).
 */

export const MODULE_IDS = [
  "expiry",
  "batches",
  "variants",
  "bulk_to_unit",
  "service_tickets",
  "float_shifts",
  "grading",
  "contractor_credit",
  "prep_waste",
] as const;

export type ModuleId = (typeof MODULE_IDS)[number];

export type ModuleSpec = {
  id: ModuleId;
  /** Short name for a chip or a settings row. */
  labelKey: `module.${ModuleId}`;
  /** One sentence: what it adds, and to whom. */
  hintKey: `module.${ModuleId}.hint`;
  /** Where it belongs in the settings list. */
  group: "stock" | "counter" | "books";
  /**
   * The legacy preset this module drives, when it drives one. Kept because the
   * product form, the intake screen and the batch planner still read `Presets`
   * — the world does not need two ways to ask "does this shop track expiry".
   */
  preset?: "expiry" | "batches" | "variants" | "bulk_to_unit";
};

export const MODULES: Record<ModuleId, ModuleSpec> = {
  expiry: {
    id: "expiry",
    labelKey: "module.expiry",
    hintKey: "module.expiry.hint",
    group: "stock",
    preset: "expiry",
  },
  batches: {
    id: "batches",
    labelKey: "module.batches",
    hintKey: "module.batches.hint",
    group: "stock",
    preset: "batches",
  },
  variants: {
    id: "variants",
    labelKey: "module.variants",
    hintKey: "module.variants.hint",
    group: "stock",
    preset: "variants",
  },
  bulk_to_unit: {
    id: "bulk_to_unit",
    labelKey: "module.bulk_to_unit",
    hintKey: "module.bulk_to_unit.hint",
    group: "counter",
    preset: "bulk_to_unit",
  },
  service_tickets: {
    id: "service_tickets",
    labelKey: "module.service_tickets",
    hintKey: "module.service_tickets.hint",
    group: "counter",
  },
  float_shifts: {
    id: "float_shifts",
    labelKey: "module.float_shifts",
    hintKey: "module.float_shifts.hint",
    group: "books",
  },
  grading: {
    id: "grading",
    labelKey: "module.grading",
    hintKey: "module.grading.hint",
    group: "stock",
  },
  contractor_credit: {
    id: "contractor_credit",
    labelKey: "module.contractor_credit",
    hintKey: "module.contractor_credit.hint",
    group: "books",
  },
  prep_waste: {
    id: "prep_waste",
    labelKey: "module.prep_waste",
    hintKey: "module.prep_waste.hint",
    group: "counter",
  },
};

export const MODULE_LIST: ModuleSpec[] = MODULE_IDS.map((id) => MODULES[id]);

/**
 * Is this string a module id?
 *
 * Used on the way *in* — a settings blob written by an older app, a hand-edited
 * backup, a sync payload from a newer build. Anything unrecognised is dropped
 * rather than trusted, so an unknown module can never reach `hasModule()`.
 */
export function isModuleId(value: unknown): value is ModuleId {
  return typeof value === "string" && (MODULE_IDS as readonly string[]).includes(value);
}

/** Keep only the ids this build knows, in registry order, without duplicates. */
export function sanitiseModules(value: unknown): ModuleId[] {
  if (!Array.isArray(value)) return [];
  const wanted = new Set(value.filter(isModuleId));
  return MODULE_IDS.filter((id) => wanted.has(id));
}
