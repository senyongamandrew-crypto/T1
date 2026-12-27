/**
 * The live board behind the Sell screen: one card per fired order.
 *
 * The pass on the kitchen wall (`/orders`) is a cook's screen — stations, a
 * printer, plates. This is the **waiter's** screen: a phone in an apron pocket
 * that has to answer three questions in a second — what came in, how long it has
 * been waiting, and what do I do with it.
 *
 * A card is a **slip**, not a table. A table that orders twice has two cards,
 * because one card with eight lines is how the second order gets forgotten. The
 * table's code is on every card, so merging them back at the till is obvious.
 *
 * Nothing here reads IndexedDB or React: the board's arithmetic is a pure
 * function of rows and a clock, which is what makes the timers honest across a
 * reload and the filters testable.
 */
import type { OrderSlip, OrderSlipItem, OrderSlipStatus, TableTab, TableTabLine } from "@/types/domain";
import { formatWait, slipSeconds, waitBand, type WaitBand } from "./pass";

export const LIVE_FILTERS = ["all", "new", "preparing", "ready", "completed"] as const;
export type LiveFilter = (typeof LIVE_FILTERS)[number];

/** The status words on a card. `REJECTED` is a dead order, not a stage. */
export type LiveStatus = "NEW" | "PREPARING" | "READY" | "SERVED" | "REJECTED";

export function liveStatus(status: OrderSlipStatus): LiveStatus {
  switch (status) {
    case "PENDING":
      return "NEW";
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

/** Which tab a status belongs under, when the board is filtered. */
export function liveBucket(status: LiveStatus): Exclude<LiveFilter, "all"> {
  if (status === "NEW") return "new";
  if (status === "PREPARING") return "preparing";
  if (status === "READY") return "ready";
  return "completed";
}

export function matchesLiveFilter(status: LiveStatus, filter: LiveFilter): boolean {
  return filter === "all" || liveBucket(status) === filter;
}

/** Everything the waiter's card draws, already resolved against the tab. */
export type LiveOrderCard = {
  slip: OrderSlip;
  tab: TableTab | null;
  status: LiveStatus;
  /** The slip's own lines, in the order they were rung. */
  lines: { item: OrderSlipItem; line: TableTabLine | null }[];
  /** What this slip is worth: live lines only, at the price they were rung at. */
  total: number;
  /** Plates on this slip, not the table's whole order. */
  count: number;
  /** Seconds waiting; frozen when the plate is ready or served. */
  seconds: number;
  wait: string;
  band: WaitBand;
  /** The tab has been settled: the money is in the drawer. */
  paid: boolean;
  /** Ordered from a guest's own phone rather than rung up at the till. */
  from_guest: boolean;
  guest_name: string | null;
  guest_phone: string | null;
  note: string | null;
};

/** Live lines only: a voided line is not on the plate and not on the bill. */
function liveQtyOf(line: TableTabLine): number {
  return Math.max(0, Math.round(line.qty) - Math.max(0, Math.round(line.void_qty)));
}

/**
 * Build one card.
 *
 * The subtotal is the **slip's** items, never the tab's: two orders from Table 4
 * are two prices, and showing the table's running total on both would have a
 * waiter asking for the same money twice.
 */
export function buildLiveCard(input: {
  slip: OrderSlip;
  items: readonly OrderSlipItem[];
  lineById: Map<string, TableTabLine>;
  tab: TableTab | null;
  nowIso: string;
}): LiveOrderCard {
  const { slip, items, lineById, tab, nowIso } = input;
  const lines = items
    .filter((item) => !item.deleted_at && !item.void_reason)
    .map((item) => ({ item, line: lineById.get(item.tab_line_id) ?? null }));

  let total = 0;
  let count = 0;
  for (const { item, line } of lines) {
    const qty = Math.max(0, Math.round(item.qty));
    if (qty === 0) continue;
    const price = Math.max(0, Math.round(line?.unit_price ?? 0));
    total += qty * price;
    count += qty;
  }

  const frozenAt = slip.status === "READY" ? slip.ready_at : slip.status === "SERVED" ? slip.served_at : null;
  const seconds = slipSeconds(slip.sent_at, nowIso, frozenAt);
  const paid = Boolean(tab && tab.status === "CLOSED" && tab.sale_id);

  return {
    slip,
    tab,
    status: liveStatus(slip.status),
    lines,
    total,
    count,
    seconds,
    wait: formatWait(seconds),
    band: waitBand(slip.sent_at, nowIso, slip.status, frozenAt),
    paid,
    from_guest: slip.source === "qr" || Boolean(tab?.guest_phone || tab?.guest_name),
    guest_name: tab?.guest_name ?? null,
    guest_phone: tab?.guest_phone ?? null,
    note: slip.notes ?? tab?.note ?? null,
  };
}

/** New and ready are the two states that need a human right now. */
export function liveBadgeCount(statuses: readonly LiveStatus[]): number {
  return statuses.filter((status) => status === "NEW" || status === "READY").length;
}

/** The badge on the Sell header: "3 orders need you". */
export function liveCounts(cards: readonly LiveOrderCard[]): Record<LiveFilter, number> {
  const counts: Record<LiveFilter, number> = {
    all: cards.length,
    new: 0,
    preparing: 0,
    ready: 0,
    completed: 0,
  };
  for (const card of cards) counts[liveBucket(card.status)] += 1;
  return counts;
}

/** Newest first: a queue is read from the bottom of the pass up. */
export function sortLiveCards(cards: readonly LiveOrderCard[]): LiveOrderCard[] {
  return [...cards].sort((a, b) => b.slip.sent_at.localeCompare(a.slip.sent_at));
}

/** A reason is required, and it is read by the guest — so it has to say why. */
export function rejectProblem(reason: string): string | null {
  const clean = reason.trim();
  if (clean.length < 3) return "reason";
  if (clean.length > 120) return "reason";
  return null;
}

/** "Table 4 · #0007 · 04:12" — what a runner reads off the card header. */
export function liveCardLine(card: Pick<LiveOrderCard, "slip" | "wait">): string {
  return `${card.slip.tab_code} · #${card.slip.order_number} · ${card.wait}`;
}
