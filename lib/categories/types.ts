/**
 * The shapes a category profile is made of.
 *
 * Kept apart from the registry so the registry file is a table you can read in
 * one screen, and apart from `lib/onboarding/categories.ts` (which re-exports
 * these for the wizard) so there is exactly one definition of each type.
 */
import type { ModuleId } from "./modules";
import type { BusinessCategory, ProductUnit, VatClass } from "@/types/domain";
import type { TranslationKey } from "@/lib/i18n";

/** The four switches the product, intake and batch screens already understand. */
export type Presets = {
  expiry: boolean;
  batches: boolean;
  variants: boolean;
  bulk_to_unit: boolean;
};

/** What the onboarding wizard, the category chip and the wizard summary read. */
export type CategoryProfile = {
  code: BusinessCategory;
  labelKey: TranslationKey;
  emoji: string;
  /** What this shop does, in the shopkeeper's words. Shown under the chip. */
  blurbKey: TranslationKey;
  /**
   * `goods` — a counter that hands things over.
   * `mixed` — a counter that also books work: tickets, a float, a chair.
   */
  saleMode: "goods" | "mixed";
  /** Modules the category cannot run without; re-derived on every read. */
  essentials: ModuleId[];
  /** Modules the owner may switch on for their own trade. */
  addons: ModuleId[];
  /** Suggested default units for new products in this category. */
  units: ProductUnit[];
  starter: StarterItem[];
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
  /**
   * Work, not stock: a haircut, a repair, a bill payment. Service items open
   * with no shelf row at all, and the till sells them without touching stock —
   * otherwise a salon could not sell its first haircut ("only 0 left").
   */
  service?: boolean;
};
