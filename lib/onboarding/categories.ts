/**
 * Onboarding's view of the category registry.
 *
 * The registry itself lives in `lib/categories/` — it grew teeth (service shapes,
 * float shifts, grading), and the wizard only ever needed three things from it:
 * the list to render, the profile to prefill, and the presets to confirm. This
 * file keeps those three names so nothing that already imported them had to
 * change, and so there is still exactly one place that decides what a category
 * means.
 */
export {
  CATEGORY_LIST,
  CATEGORY_PROFILES,
  categoryLabelKey,
  hasModule,
  moduleChoices,
  presetsFor,
  presetsFromModules,
  profileOf,
  resolveModules,
} from "@/lib/categories/registry";
export { MODULE_IDS, MODULES, MODULE_LIST, isModuleId, sanitiseModules } from "@/lib/categories/modules";
export type { ModuleId, ModuleSpec } from "@/lib/categories/modules";
export type { CategoryProfile, Presets, StarterItem } from "@/lib/categories/types";
