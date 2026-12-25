/**
 * Core exchange — the arithmetic of holding money for an old part.
 *
 * A core charge is not a price and not a discount: it is a **deposit**. The
 * customer pays it with the bill, the shop owes it back the day the old
 * alternator comes through the door, and if the part never comes back the shop
 * may keep it — but only a manager may decide that, and only after the window.
 *
 * This file is the part that must be right before any money or stock moves:
 *
 *   1. what a rule may say (a core value, a window in days, condition notes),
 *   2. when the window closes and how many days are left,
 *   3. how much of the deposit a given quantity of returned cores releases,
 *   4. what a forfeiture would recognise, and when it is allowed at all,
 *   5. the name and SKU of the Scrap / Rebuild bucket the part goes into.
 *
 * Pure functions only: `tests/core-exchange.test.ts` pins them without a browser.
 */
import type { CoreDepositRule, CoreLedgerEntry, CoreStatus } from "@/types/domain";

export const CORE_RULE_LIMITS = {
  /** A core worth more than the part it secures is a pricing mistake. */
  maxCoreValueUgx: 5_000_000,
  maxWindowDays: 365,
  minWindowDays: 1,
  maxNotes: 240,
  maxPartName: 80,
} as const;

export const DEFAULT_CORE_WINDOW_DAYS = 30;

/** What the rule panel stores, before it is a row. */
export type CoreRuleDraft = {
  core_value_ugx: number;
  return_window_days: number;
  condition_notes: string;
  is_active?: boolean;
};

/** Normalise and validate a rule; throws the sentence the counter can read. */
export function cleanCoreRule(draft: CoreRuleDraft): CoreRuleDraft {
  const value = Math.round(Number(draft.core_value_ugx) || 0);
  if (value <= 0) throw new Error("A core charge must be more than zero.");
  if (value > CORE_RULE_LIMITS.maxCoreValueUgx) {
    throw new Error("That core value is not a part's deposit — check the zeros.");
  }
  const days = Math.round(Number(draft.return_window_days) || 0);
  if (days < CORE_RULE_LIMITS.minWindowDays || days > CORE_RULE_LIMITS.maxWindowDays) {
    throw new Error(`A return window is between 1 and ${CORE_RULE_LIMITS.maxWindowDays} days.`);
  }
  const notes = draft.condition_notes.trim();
  if (notes.length > CORE_RULE_LIMITS.maxNotes) {
    throw new Error("The condition notes are too long for a receipt stub.");
  }
  return {
    core_value_ugx: value,
    return_window_days: days,
    condition_notes: notes,
    is_active: draft.is_active !== false,
  };
}

/** The deposit a bill carries for `qty` units of a product. */
export function coreDepositFor(rule: Pick<CoreDepositRule, "core_value_ugx"> | null, qty: number): number {
  if (!rule) return 0;
  return Math.max(0, Math.round(rule.core_value_ugx)) * Math.max(0, Math.round(qty));
}

/** `sale date + window` as an ISO instant. */
export function dueDateFor(startIso: string, windowDays: number): string {
  const days = Math.max(1, Math.min(CORE_RULE_LIMITS.maxWindowDays, Math.round(windowDays)));
  return new Date(new Date(startIso).getTime() + days * 86_400_000).toISOString();
}

/** Whole days until the part is due; negative once it is late. */
export function daysLeft(entry: Pick<CoreLedgerEntry, "due_date">, nowIso: string): number {
  return Math.ceil(
    (new Date(entry.due_date).getTime() - new Date(nowIso).getTime()) / 86_400_000,
  );
}

/** Only an outstanding entry can be late — a returned one is settled. */
export function isOverdue(
  entry: Pick<CoreLedgerEntry, "due_date" | "status">,
  nowIso: string,
): boolean {
  return entry.status === "AWAITING_CORE" && daysLeft(entry, nowIso) < 0;
}

/** What is still unreturned on an entry. */
export function outstandingQty(entry: Pick<CoreLedgerEntry, "qty_owed" | "qty_returned">): number {
  return Math.max(0, Math.round(entry.qty_owed) - Math.round(entry.qty_returned));
}

/** The money a forfeiture would recognise now. */
export function forfeitable(entry: Pick<CoreLedgerEntry, "expected_value_ugx" | "refunded_ugx">): number {
  return Math.max(0, Math.round(entry.expected_value_ugx) - Math.round(entry.refunded_ugx));
}

/**
 * The refund for returning `qty` cores.
 *
 * The deposit is split across the units owed, so returning one of three pays a
 * third — and the last core collects the remainder, never a rounded shilling
 * lost or found. It is capped by what is still held.
 */
export function refundFor(
  entry: Pick<CoreLedgerEntry, "expected_value_ugx" | "refunded_ugx" | "qty_owed" | "qty_returned">,
  qty: number,
): number {
  const owed = Math.max(1, Math.round(entry.qty_owed));
  const take = Math.max(0, Math.min(Math.round(qty), outstandingQty(entry)));
  if (take === 0) return 0;
  const already = Math.max(0, Math.round(entry.refunded_ugx));
  const total = Math.max(0, Math.round(entry.expected_value_ugx));
  const target = take === outstandingQty(entry)
    ? total - already
    : Math.round((total * (Math.round(entry.qty_returned) + take)) / owed) - already;
  return Math.max(0, Math.min(target, total - already));
}

/** Why a return cannot be booked yet, or null when it can. */
export function returnProblem(
  entry: Pick<CoreLedgerEntry, "status" | "qty_owed" | "qty_returned" | "customer_id">,
  qty: number,
  method: string,
): string | null {
  if (entry.status !== "AWAITING_CORE") {
    return entry.status === "FORFEITED"
      ? "That deposit was already kept — it cannot be refunded."
      : "That core has already been settled.";
  }
  if (!Number.isInteger(qty) || qty <= 0) return "Return at least one core.";
  if (qty > outstandingQty(entry)) {
    return `Only ${outstandingQty(entry)} core${outstandingQty(entry) === 1 ? "" : "s"} still owed.`;
  }
  if (method === "credit" && !entry.customer_id) {
    return "A walk-in has no tab to credit — refund cash or mobile money.";
  }
  if (!["cash", "mtn_momo", "airtel_money", "credit"].includes(method)) {
    return "A core refund comes back as cash, mobile money or a credit to the tab.";
  }
  return null;
}

/** Why a forfeiture is refused, or null when the window has closed and a PIN is present. */
export function forfeitProblem(
  entry: Pick<CoreLedgerEntry, "status" | "due_date" | "expected_value_ugx" | "refunded_ugx">,
  nowIso: string,
  approved: boolean,
): string | null {
  if (entry.status !== "AWAITING_CORE") return "Only an outstanding core can be forfeited.";
  if (daysLeft(entry, nowIso) >= 0) {
    return "The return window is still open — the mechanic has time to bring the part back.";
  }
  if (forfeitable(entry) <= 0) return "There is no deposit left to keep.";
  if (!approved) return "Keeping a customer's deposit needs an Owner or Manager PIN.";
  return null;
}

/** What the status becomes after a return of `qty` cores. */
export function statusAfterReturn(
  entry: Pick<CoreLedgerEntry, "qty_owed" | "qty_returned">,
  qty: number,
): CoreStatus {
  return Math.round(entry.qty_returned) + Math.round(qty) >= Math.round(entry.qty_owed)
    ? "RETURNED_FULL"
    : "AWAITING_CORE";
}

/** The fields every board/summary decision actually needs. */
export type CoreFacts = Pick<
  CoreLedgerEntry,
  | "status"
  | "expected_value_ugx"
  | "refunded_ugx"
  | "forfeited_ugx"
  | "qty_owed"
  | "qty_returned"
  | "due_date"
>;

export type CoreSummary = {
  /** Money the shop is holding for parts not yet back. */
  heldUgx: number;
  /** Cores still outstanding across every open entry. */
  unitsOut: number;
  openCount: number;
  overdueCount: number;
  overdueUgx: number;
  /** Deposits kept — recognised income, not held money. */
  forfeitedUgx: number;
  /** Money handed back for cores that came home. */
  refundedUgx: number;
  returnedCount: number;
};

/** The numbers the board and the Ledgers view read. */
export function summariseCores(
  entries: readonly CoreFacts[],
  nowIso: string,
): CoreSummary {
  return entries.reduce<CoreSummary>(
    (sum, entry) => {
      const open = entry.status === "AWAITING_CORE";
      const owed = outstandingQty(entry);
      const late = isOverdue(entry, nowIso);
      return {
        heldUgx: sum.heldUgx + (open ? forfeitable(entry) : 0),
        unitsOut: sum.unitsOut + (open ? owed : 0),
        openCount: sum.openCount + (open ? 1 : 0),
        overdueCount: sum.overdueCount + (late ? 1 : 0),
        overdueUgx: sum.overdueUgx + (late ? forfeitable(entry) : 0),
        // What the forfeiture actually recognised, frozen on the row — not
        // recomputed from today's arithmetic.
        forfeitedUgx:
          sum.forfeitedUgx +
          (entry.status === "FORFEITED"
            ? Math.max(0, Math.round(entry.forfeited_ugx ?? forfeitable(entry)))
            : 0),
        refundedUgx: sum.refundedUgx + Math.max(0, Math.round(entry.refunded_ugx)),
        returnedCount: sum.returnedCount + (entry.status === "RETURNED_FULL" ? 1 : 0),
      };
    },
    {
      heldUgx: 0,
      unitsOut: 0,
      openCount: 0,
      overdueCount: 0,
      overdueUgx: 0,
      forfeitedUgx: 0,
      refundedUgx: 0,
      returnedCount: 0,
    },
  );
}

/** The part a mechanic is asked to bring back — the product name, frozen. */
export function corePartName(product: { name: string; sku?: string | null }): string {
  return product.name.trim().slice(0, CORE_RULE_LIMITS.maxPartName);
}

/** The Scrap / Rebuild product a returned core becomes. */
export function scrapPartName(partName: string): string {
  return `Scrap / Rebuild · ${partName.trim()}`.slice(0, CORE_RULE_LIMITS.maxPartName);
}

/** A SKU a new-unit SKU can never collide with: `SCRAP-<slug>`. */
export function scrapSku(partName: string, productId: string): string {
  const slug = partName
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24);
  return `SCRAP-${slug || "CORE"}-${productId.slice(-4).toUpperCase()}`;
}

/** Sort for the board: overdue first, then soonest due. */
export function sortForBoard<T extends Pick<CoreLedgerEntry, "status" | "due_date">>(
  entries: readonly T[],
  nowIso: string,
): T[] {
  return [...entries].sort((a, b) => {
    const lateA = isOverdue(a, nowIso) ? 0 : 1;
    const lateB = isOverdue(b, nowIso) ? 0 : 1;
    if (lateA !== lateB) return lateA - lateB;
    return a.due_date.localeCompare(b.due_date);
  });
}
