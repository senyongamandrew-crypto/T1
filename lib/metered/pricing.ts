/**
 * Metered pricing — pages, copies and the arithmetic a print shop argues about.
 *
 * A photocopy is not one price. It is **a quantity break, a modifier and a
 * floor**: twelve pages cost less each than one, colour costs more than black,
 * A3 costs more than A4, and the shop will not start the machine for 50
 * shillings. Whoever works the counter has to be able to say the number out loud
 * before the customer decides, so this file is pure arithmetic that the modal,
 * the receipt and the tests all share.
 *
 * The order of operations is fixed and visible:
 *
 *   1. the tier is chosen by the **page count** (the quantity billed),
 *   2. the colour and A3 uplifts are applied to that tier's unit rate,
 *   3. the unit rate is multiplied by the pages,
 *   4. the floor (`min_charge_ugx`) lifts the subtotal,
 *   5. the total is rounded **up** to `rounding_step` — never down, because the
 *      shop must not lose shillings to a rounding step it chose for convenience.
 *
 * Consumables are counted on **sheets**, not sides: a double-sided job prints two
 * pages on one sheet of paper, and the ream only loses one.
 */
import type {
  MeteredConsumable,
  MeteredPaperSize,
  MeteredService,
  MeteredTier,
} from "@/types/domain";

export const METERED_LIMITS = {
  /** A page above this is a typo, not a print run. */
  maxPages: 5_000,
  /** No single page costs more than this in Uganda. */
  maxUnitRateUgx: 1_000_000,
  maxRatePerMinuteUgx: 500_000,
  maxMinChargeUgx: 5_000_000,
  maxTiers: 8,
  /** 0–500%: colour or A3 can at most sextuple a page. */
  maxUpliftPct: 500,
  maxConsumables: 6,
  maxQtyPerUnit: 100,
  maxNameLength: 60,
  maxStationLength: 24,
} as const;

/** The rounding steps the till offers — a coin the shop actually has. */
export const ROUNDING_STEPS = [1, 50, 100, 200, 500, 1_000] as const;

/** What the calculator was told: a job, not a service. */
export type MeteredJob = {
  pages: number;
  colour: boolean;
  duplex: boolean;
  paper: MeteredPaperSize;
};

export type MeteredPrice = {
  /** Sides actually printed — the quantity the tier is chosen by. */
  pages: number;
  /** Physical sheets the ream loses. */
  sheets: number;
  /** Per-page rate after the tier and the modifiers. */
  unitRateUgx: number;
  /** Which rung of the price ladder applied (0 = base rate). */
  tierIndex: number;
  /** `unitRateUgx × pages`, before the floor and the rounding. */
  grossUgx: number;
  /** Set when `min_charge_ugx` lifted the job above its arithmetic. */
  floorApplied: boolean;
  /** Set when the rounding step moved the number up. */
  roundedUpUgx: number;
  /** What the customer pays. */
  totalUgx: number;
  /** Raw stock this job consumes, per product, in base units. */
  consumables: { product_id: string; quantity: number }[];
};

/** The rate for a page count, before colour/A3. Highest reachable tier wins. */
export function unitRateFor(
  service: Pick<MeteredService, "base_rate_ugx" | "tiers">,
  pages: number,
): { rateUgx: number; tierIndex: number } {
  const qty = Math.max(1, Math.round(pages));
  const tiers = [...(service.tiers ?? [])]
    .filter((tier) => Number.isFinite(tier.min_qty) && Number.isFinite(tier.unit_rate_ugx))
    .sort((a, b) => a.min_qty - b.min_qty);
  let rateUgx = Math.max(0, Math.round(service.base_rate_ugx));
  let tierIndex = 0;
  tiers.forEach((tier, index) => {
    if (qty >= Math.round(tier.min_qty)) {
      rateUgx = Math.max(0, Math.round(tier.unit_rate_ugx));
      tierIndex = index + 1;
    }
  });
  return { rateUgx, tierIndex };
}

/** Round **up** to the step: 1 234 at 100 becomes 1 300, never 1 200. */
export function roundUpTo(value: number, step: number): number {
  const unit = Math.max(1, Math.round(step));
  const amount = Math.max(0, Math.round(value));
  return Math.ceil(amount / unit) * unit;
}

/** One page's rate with the colour and paper uplifts applied. */
export function modifiedRate(
  service: Pick<MeteredService, "colour_uplift_pct" | "a3_uplift_pct">,
  rateUgx: number,
  job: Pick<MeteredJob, "colour" | "paper">,
): number {
  let rate = Math.max(0, Math.round(rateUgx));
  const colour = Math.min(METERED_LIMITS.maxUpliftPct, Math.max(0, Math.round(service.colour_uplift_pct)));
  const a3 = Math.min(METERED_LIMITS.maxUpliftPct, Math.max(0, Math.round(service.a3_uplift_pct)));
  if (job.colour) rate = Math.round((rate * (100 + colour)) / 100);
  if (job.paper === "A3") rate = Math.round((rate * (100 + a3)) / 100);
  return rate;
}

/** Sheets a job uses: a double-sided page shares one sheet with its neighbour. */
export function sheetsFor(pages: number, duplex: boolean): number {
  const sides = Math.max(0, Math.round(pages));
  return duplex ? Math.ceil(sides / 2) : sides;
}

/** Raw stock the job eats, counted per sheet, grouped by product. */
export function consumablesFor(
  links: readonly MeteredConsumable[],
  sheets: number,
): { product_id: string; quantity: number }[] {
  const byProduct = new Map<string, number>();
  for (const link of links) {
    if (!link.product_id) continue;
    const perSheet = Number(link.qty_per_unit);
    if (!Number.isFinite(perSheet) || perSheet <= 0) continue;
    // Sheets can be fractional in the rule (one staple per 10 booklets); the
    // shelf is whole units, so the take rounds **up** rather than silently
    // printing on paper nobody counted.
    const take = Math.ceil(perSheet * Math.max(0, sheets));
    if (take <= 0) continue;
    byProduct.set(link.product_id, (byProduct.get(link.product_id) ?? 0) + take);
  }
  return [...byProduct.entries()].map(([product_id, quantity]) => ({ product_id, quantity }));
}

/**
 * Price one job.
 *
 * The floor is compared against the **goods**, not the total: a shop that says
 * "minimum 500" means the copy itself, and then the rounding step turns 500 into
 * 500 — not 600 because the floor was added to a rounded number twice.
 */
export function priceMetered(
  service: Pick<
    MeteredService,
    | "base_rate_ugx"
    | "min_charge_ugx"
    | "rounding_step"
    | "tiers"
    | "colour_uplift_pct"
    | "a3_uplift_pct"
    | "consumable_links"
  >,
  job: MeteredJob,
): MeteredPrice {
  const pages = Math.max(1, Math.min(METERED_LIMITS.maxPages, Math.round(job.pages) || 1));
  const { rateUgx, tierIndex } = unitRateFor(service, pages);
  const unitRateUgx = modifiedRate(service, rateUgx, job);
  const grossUgx = unitRateUgx * pages;
  const floor = Math.max(0, Math.round(service.min_charge_ugx));
  const floorApplied = grossUgx < floor;
  const beforeRounding = Math.max(grossUgx, floor);
  const totalUgx = roundUpTo(beforeRounding, service.rounding_step);
  const sheets = sheetsFor(pages, job.duplex);
  return {
    pages,
    sheets,
    unitRateUgx,
    tierIndex,
    grossUgx,
    floorApplied,
    roundedUpUgx: totalUgx - beforeRounding,
    totalUgx,
    consumables: consumablesFor(service.consumable_links ?? [], sheets),
  };
}

/** What the calculator prints under the price: "12 pages · 6 sheets · colour · A4". */
export function jobSummary(job: MeteredJob, price: Pick<MeteredPrice, "pages" | "sheets">): string {
  const bits = [
    `${price.pages} ${price.pages === 1 ? "page" : "pages"}`,
    `${price.sheets} ${price.sheets === 1 ? "sheet" : "sheets"}`,
    job.colour ? "colour" : "B&W",
    job.paper,
    job.duplex ? "double-sided" : "single-sided",
  ];
  return bits.join(" · ");
}

/** Why a price list cannot be saved, or null when it can. */
export function serviceProblem(draft: {
  name: string;
  product_id: string;
  billing_mode: string;
  base_rate_ugx: number;
  rate_per_minute_ugx: number;
  min_charge_ugx: number;
  rounding_step: number;
  tiers: readonly MeteredTier[];
  consumable_links: readonly MeteredConsumable[];
}): string | null {
  const name = draft.name.trim();
  if (name.length < 2) return "Give the service a name the customer would recognise.";
  if (name.length > METERED_LIMITS.maxNameLength) return "That name is too long for a receipt line.";
  if (!draft.product_id) return "A metered service must sell as a product the till knows.";
  if (draft.billing_mode !== "PER_UNIT_TIERED" && draft.billing_mode !== "PER_MINUTE") {
    return "A metered service is either per page or per minute.";
  }
  if (draft.billing_mode === "PER_UNIT_TIERED") {
    const base = Math.round(draft.base_rate_ugx);
    if (!(base > 0)) return "A page needs a price.";
    if (base > METERED_LIMITS.maxUnitRateUgx) return "That page price is not a price — check the zeros.";
  } else {
    const rate = Math.round(draft.rate_per_minute_ugx);
    if (!(rate > 0)) return "A minute needs a price.";
    if (rate > METERED_LIMITS.maxRatePerMinuteUgx) return "That minute rate is not a price — check the zeros.";
  }
  const floor = Math.round(draft.min_charge_ugx);
  if (floor < 0 || floor > METERED_LIMITS.maxMinChargeUgx) return "That minimum charge is out of range.";
  if (!(Math.round(draft.rounding_step) >= 1)) return "A rounding step is at least one shilling.";
  if (draft.tiers.length > METERED_LIMITS.maxTiers) return "Eight quantity breaks is already a lot to read.";
  let previous = 0;
  for (const tier of draft.tiers) {
    const min = Math.round(tier.min_qty);
    const rate = Math.round(tier.unit_rate_ugx);
    if (!(min > 0)) return "Every price break starts at a page count above zero.";
    if (min <= previous) return "Price breaks must go up: 1, then 20, then 100.";
    if (!(rate > 0)) return "A price break needs a rate.";
    if (rate > METERED_LIMITS.maxUnitRateUgx) return "That break rate is not a price — check the zeros.";
    previous = min;
  }
  if (draft.consumable_links.length > METERED_LIMITS.maxConsumables) {
    return "Six consumables is the most one job can eat.";
  }
  for (const link of draft.consumable_links) {
    if (!link.product_id) return "Pick the stock a page consumes.";
    const per = Number(link.qty_per_unit);
    if (!Number.isFinite(per) || per <= 0) return "A consumable needs a quantity per page.";
    if (per > METERED_LIMITS.maxQtyPerUnit) return "That is more stock per page than a job can use.";
  }
  return null;
}
