/**
 * The pass — what the kitchen is told, and when.
 *
 * A restaurant's till and its kitchen are two clocks on one order. This file is
 * the arithmetic between them, and it exists because of one rule that a busy
 * Saturday makes easy to break:
 *
 *   **a slip is sent once.** When a table adds two more beers and a dessert an
 *   hour into dinner, the waiter taps “send” again — and the kitchen must not be
 *   handed a second copy of the steak it is already plating. So every tab line
 *   remembers how many of itself have already been fired (`sent_qty`) and how
 *   many were voided after firing (`void_qty`), and a send is only ever the
 *   difference: `qty − void_qty − sent_qty`.
 *
 * Nothing here touches IndexedDB. The write path in `lib/db/order-slips.ts` calls
 * `sendPlan` **inside** the transaction, against freshly-read lines, so two
 * waiters tapping send at once cannot each fire the same plate.
 */
import type { OrderCourse, OrderSlipStatus, OrderSlipItem } from "@/types/domain";

export const PASS_LIMITS = {
  maxSeats: 40,
  maxQty: 99,
  /** A tab above this is a typo, not a dinner. */
  maxLines: 60,
  maxModifiers: 6,
  maxModifierLength: 28,
  maxNoteLength: 120,
  maxStationName: 24,
  maxTabCode: 24,
  maxVoidReason: 120,
  /** The kitchen's colours: calm, watch it, late. */
  warmAfterMinutes: 15,
  lateAfterMinutes: 25,
} as const;

/** The fields a send decision needs from a tab line. */
export type SendLine = {
  id: string;
  product_id: string;
  product_name: string;
  qty: number;
  sent_qty: number;
  void_qty: number;
  modifiers: string[];
  course: OrderCourse;
  station_id: string | null;
  note: string | null;
};

/** A station's share of one send. */
export type SendGroup = {
  station_id: string;
  items: { line: SendLine; qty: number }[];
};

/** How much of this line has not been fired yet. Never negative. */
export function pendingQty(line: Pick<SendLine, "qty" | "sent_qty" | "void_qty">): number {
  const qty = Math.max(0, Math.round(line.qty));
  const sent = Math.max(0, Math.round(line.sent_qty));
  const voided = Math.max(0, Math.round(line.void_qty));
  return Math.max(0, qty - voided - sent);
}

/** What is still on the table: ordered, not voided. */
export function liveQty(line: Pick<SendLine, "qty" | "void_qty">): number {
  return Math.max(0, Math.round(line.qty) - Math.max(0, Math.round(line.void_qty)));
}

/**
 * The send: only the difference, grouped by the station that cooks it.
 *
 * A line with no station is routed to `fallbackStation` when the shop has one,
 * so a single-pass restaurant does not have to fill a station on every product.
 * Lines that are fully fired (or fully voided) produce nothing at all — that is
 * the delta rule, and it is the whole feature.
 */
export function sendPlan(
  lines: readonly SendLine[],
  fallbackStation: string | null = null,
): SendGroup[] {
  const groups = new Map<string, SendGroup>();
  for (const line of lines) {
    const qty = pendingQty(line);
    if (qty <= 0) continue;
    const station = line.station_id ?? fallbackStation;
    if (!station) continue;
    const group = groups.get(station) ?? { station_id: station, items: [] };
    group.items.push({ line, qty });
    groups.set(station, group);
  }
  return [...groups.values()];
}

/** Everything not yet fired, across the whole tab — what “send” would send. */
export function unsentTotal(lines: readonly SendLine[]): number {
  return lines.reduce((sum, line) => sum + pendingQty(line), 0);
}

/** What the tab will cost: live lines only, at the prices they were rung at. */
export function tabTotal(
  lines: readonly { qty: number; void_qty: number; unit_price: number }[],
): number {
  return lines.reduce((sum, line) => sum + liveQty(line) * Math.max(0, Math.round(line.unit_price)), 0);
}

/** The colours on the pass: under 15 minutes is calm, 25 and over is late. */
export type WaitBand = "calm" | "warm" | "late" | "done";

export function waitBand(
  sentAtIso: string,
  nowIso: string,
  status?: OrderSlipStatus,
  readyAtIso?: string | null,
): WaitBand {
  if (status === "READY" || status === "SERVED" || status === "VOIDED") return "done";
  const sent = new Date(sentAtIso).getTime();
  if (!Number.isFinite(sent)) return "calm";
  const end = readyAtIso ? new Date(readyAtIso).getTime() : new Date(nowIso).getTime();
  const minutes = Math.floor((Math.max(sent, end) - sent) / 60_000);
  if (minutes >= PASS_LIMITS.lateAfterMinutes) return "late";
  if (minutes >= PASS_LIMITS.warmAfterMinutes) return "warm";
  return "calm";
}

/** Seconds a slip has been waiting — the screen's ticking number. */
export function slipSeconds(sentAtIso: string, nowIso: string, readyAtIso?: string | null): number {
  const sent = new Date(sentAtIso).getTime();
  if (!Number.isFinite(sent)) return 0;
  const end = readyAtIso ? new Date(readyAtIso).getTime() : new Date(nowIso).getTime();
  return Math.max(0, Math.floor((Math.max(sent, end) - sent) / 1000));
}

/** "07:35" / "1:07:35" — the clock in the card's corner. */
export function formatWait(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  const two = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${two(m)}:${two(s)}` : `${two(m)}:${two(s)}`;
}

/** The board's one-tap advance: Start → Ready → Served. Forward only. */
export function nextSlipStatus(status: OrderSlipStatus): "PREPARING" | "READY" | "SERVED" | null {
  if (status === "PENDING") return "PREPARING";
  if (status === "PREPARING") return "READY";
  if (status === "READY") return "SERVED";
  return null;
}

/** A slip never goes backwards by a stray tap, and a void is not a stage. */
export function canAdvance(from: OrderSlipStatus, to: OrderSlipStatus): boolean {
  return nextSlipStatus(from) === to;
}

/** A voided line is stock the kitchen already cooked; the reason is the receipt. */
export function voidProblem(
  reason: string,
  hasApproval: boolean,
  allowed: boolean,
): string | null {
  if (reason.trim().length < 5) return "Say why the item is being voided — “sent by mistake”, “customer left”.";
  if (reason.trim().length > PASS_LIMITS.maxVoidReason) return "That reason is too long for the slip.";
  if (!allowed && !hasApproval) return "Only a manager can void an item the kitchen has already started.";
  return null;
}

/** A station name short enough to print on a slip and shout across a pass. */
export function stationNameProblem(name: string): string | null {
  const clean = name.trim();
  if (clean.length < 2) return "Name the station — “Kitchen”, “Grill”, “Bar”.";
  if (clean.length > PASS_LIMITS.maxStationName) return "That station name is too long for the slip header.";
  return null;
}

/** A tab code the floor can read out: "Table 4", "Bar 2", "Takeaway 17". */
export function tabCodeProblem(code: string): string | null {
  const clean = code.trim();
  if (clean.length < 2) return "Name the table — “Table 4”, “Bar 2”.";
  if (clean.length > PASS_LIMITS.maxTabCode) return "That table name is too long for the board.";
  return null;
}

/** "0007" — sequential per branch, zero-padded so the runner can read it out. */
export function orderNumber(seq: number): string {
  const n = Math.max(1, Math.round(seq));
  return String(n).padStart(4, "0");
}

/** The line under a slip item: "2 × Steak · MAIN · no onions". */
export function slipItemLine(item: Pick<OrderSlipItem, "qty" | "product_name" | "course" | "modifiers">): string {
  const mods = item.modifiers.filter(Boolean);
  return [
    `${item.qty} × ${item.product_name}`,
    item.course,
    ...(mods.length ? [mods.join(", ")] : []),
  ].join(" · ");
}

/** How many plates the pass is holding, for the tab badge. */
export function openSlipCount(slips: readonly { status: OrderSlipStatus }[]): number {
  return slips.filter((slip) => slip.status === "PENDING" || slip.status === "PREPARING" || slip.status === "READY")
    .length;
}
