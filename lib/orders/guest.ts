/**
 * What a guest's phone is allowed to say, and what it is not.
 *
 * The self-ordering page runs on a stranger's phone with no session, no role and
 * no reason to be trusted. So it sends **choices**, never prices: a `GuestPick`
 * names the dish, how many, and which options were tapped. The shop's own
 * catalogue turns that into money (`priceGuestPick`), exactly as the till does,
 * and anything the phone cannot back up is refused rather than guessed.
 *
 * The other half of this file is the sentence the guest reads while they wait.
 * A slip has five technical states; a customer has four feelings about their
 * dinner, and a packet of groundnuts that was refused. That mapping lives here
 * so the tracker, the till and the tests all agree on the words.
 */
import type {
  ChoiceGroup,
  OrderSlipStatus,
  Product,
} from "@/types/domain";
import {
  choiceExtra,
  choiceGroupsOf,
  describeSelection,
  isFrontDoorItem,
  optionAvailable,
  selectionProblem,
} from "@/lib/menu/kitchen";

export const GUEST_LIMITS = {
  /** One phone, one meal: more lines than this is a tap on the wrong button. */
  maxLines: 24,
  maxQtyPerLine: 20,
  maxNoteLength: 160,
  maxNameLength: 40,
  maxTableLength: 24,
  /** How long a guest may keep adding to the order they already placed. */
  maxTableCode: 24,
} as const;

/** One dish, as the guest's phone sends it. No prices — only choices. */
export type GuestPick = {
  product_id: string;
  quantity: number;
  /** The option ids per group; groups the guest skipped are absent. */
  choices?: { group_id: string; option_ids: string[] }[];
  /** "no salt", "extra soup", "cold drink" — one line, read by the kitchen. */
  note?: string | null;
};

/** What the guest's checkout sends: who, where, and what. */
export type GuestOrderDraft = {
  business_id: string;
  branch_id: string;
  table_code: string;
  guest_name?: string | null;
  guest_phone?: string | null;
  note?: string | null;
  picks: GuestPick[];
};

export type GuestPickPricing =
  | { ok: true; unit_price: number; modifiers: string[]; extras: number }
  | { ok: false; problem: "missing" | "sold_out" | "choices" | "group" };

/**
 * Price one pick against the shop's own catalogue.
 *
 * The dish is re-read here, not taken from the phone: the published price is a
 * snapshot and a guest's tap on "Chips +2,000" is a claim about *which* chips,
 * not about what they cost. A dish that has since been marked sold out, or a
 * side that has since finished, is refused with a reason the page can explain.
 */
export function priceGuestPick(
  product:
    | Pick<Product, "name" | "sell_price" | "sold_out" | "role" | "item_role" | "track_stock" | "choice_groups">
    | null,
  pick: Pick<GuestPick, "choices">,
  formatMoney: (amount: number) => string = (amount) => String(amount),
): GuestPickPricing {
  if (!product) return { ok: false, problem: "missing" };
  // Only the front door exists to a guest: a raw ingredient is refused as if it
  // were not there at all, because to the customer it is not.
  if (!isFrontDoorItem(product)) return { ok: false, problem: "missing" };
  if (product.sold_out) return { ok: false, problem: "sold_out" };

  const groups = choiceGroupsOf(product);
  const selection: Record<string, string[]> = {};
  for (const group of groups) selection[group.id] = [];

  for (const sent of pick.choices ?? []) {
    const group = groups.find((row) => row.id === sent.group_id);
    // A group that no longer exists is not a reason to refuse the meal — the
    // kitchen edited the menu while the guest was reading it, and the dish is
    // still the dish. An option that finished *is* refused, because the guest
    // would be paying for something the kitchen cannot put on the plate.
    if (!group) continue;
    for (const optionId of sent.option_ids) {
      const option = group.options.find((row) => row.id === optionId);
      if (!option) continue;
      if (!optionAvailable(option)) return { ok: false, problem: "sold_out" };
      if (!selection[group.id].includes(optionId)) selection[group.id].push(optionId);
    }
  }

  if (selectionProblem(groups, selection)) return { ok: false, problem: "choices" };

  const extras = choiceExtra(groups, selection);
  return {
    ok: true,
    unit_price: Math.round(product.sell_price) + extras,
    modifiers: describeSelection(groups, selection, formatMoney),
    extras,
  };
}

/** The group a guest must answer, or null — used to open the sheet on a tap. */
export function firstUnansweredGroup(groups: ChoiceGroup[], picked: string[]): ChoiceGroup | null {
  return groups.find((group) => (group.min_select ?? 0) > 0 && !picked.includes(group.id)) ?? null;
}

export function guestLineTotal(unitPrice: number, quantity: number): number {
  return Math.max(0, Math.round(unitPrice)) * Math.max(0, Math.round(quantity));
}

export function guestOrderTotal(lines: readonly { unit_price: number; quantity: number }[]): number {
  return lines.reduce((sum, line) => sum + guestLineTotal(line.unit_price, line.quantity), 0);
}

export function guestOrderCount(lines: readonly { quantity: number }[]): number {
  return lines.reduce((sum, line) => sum + Math.max(0, Math.round(line.quantity)), 0);
}

/**
 * Why an order cannot be sent, or null.
 *
 * Plain strings, like the rest of the pure layer: the caller owns the words and
 * the translations. What is decided here is the rule — a table, at least one
 * dish, no more than a table's worth of either.
 */
export function guestOrderProblem(draft: {
  table_code: string;
  guest_phone?: string | null;
  note?: string | null;
  picks: readonly GuestPick[];
}): string | null {
  const table = draft.table_code.trim();
  if (table.length === 0) return "table";
  if (table.length > GUEST_LIMITS.maxTableLength) return "table";
  if (draft.picks.length === 0) return "empty";
  if (draft.picks.length > GUEST_LIMITS.maxLines) return "lines";
  if ((draft.note ?? "").trim().length > GUEST_LIMITS.maxNoteLength) return "note";
  for (const pick of draft.picks) {
    if (Math.round(pick.quantity) < 1) return "quantity";
    if (Math.round(pick.quantity) > GUEST_LIMITS.maxQtyPerLine) return "quantity";
  }
  const phone = (draft.guest_phone ?? "").replace(/[^\d+]/g, "");
  // A phone is optional, but a *wrong* one is worse than none: it is the key the
  // CRM dedupes on, and two people would share one history. Empty is fine.
  if (phone.length > 0 && !/^\+?256\d{9}$|^0\d{9}$|^\+?\d{10,15}$/.test(phone)) return "phone";
  return null;
}

/** The four things a guest cares about, in order. */
export const GUEST_STEPS = ["RECEIVED", "PREPARING", "READY", "SERVED"] as const;
export type GuestStep = (typeof GUEST_STEPS)[number];

/** Where a slip has got to, in the guest's language. */
export function guestStep(status: OrderSlipStatus): GuestStep | "REJECTED" {
  switch (status) {
    case "PENDING":
      return "RECEIVED";
    case "PREPARING":
      return "PREPARING";
    case "READY":
      return "READY";
    case "SERVED":
      return "SERVED";
    case "VOIDED":
      return "REJECTED";
  }
}

/** 0-based index into `GUEST_STEPS`; -1 for a refused order. */
export function guestStepIndex(step: GuestStep | "REJECTED"): number {
  if (step === "REJECTED") return -1;
  return GUEST_STEPS.indexOf(step);
}

/** Has the guest's order finished, one way or the other? */
export function guestOrderDone(step: GuestStep | "REJECTED"): boolean {
  return step === "SERVED" || step === "REJECTED";
}

/** The wait as a guest reads it: "12 min", never a negative. */
export function guestWaitMinutes(sinceIso: string, nowIso: string): number {
  const since = new Date(sinceIso).getTime();
  const now = new Date(nowIso).getTime();
  if (!Number.isFinite(since) || !Number.isFinite(now)) return 0;
  return Math.max(0, Math.floor((now - since) / 60_000));
}

/** A table code is what the floor shouts: short, and never empty. */
export function cleanTableCode(raw: string): string {
  return raw.trim().replace(/\s+/g, " ").slice(0, GUEST_LIMITS.maxTableLength);
}
