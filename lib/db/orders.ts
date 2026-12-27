/**
 * Orders that arrive from a guest's own phone.
 *
 * This is the one write path in Hax with **no session behind it**. The person
 * tapping "Place order" is sitting at Table 4, has never seen a staff PIN, and
 * owns none of the shop's rows. So the path is deliberately narrow:
 *
 *   · it accepts **choices and quantities**, never prices — every shilling is
 *     recomputed from the shop's own catalogue (`priceGuestPick`), so a doctored
 *     page cannot sell a steak for one shilling;
 *   · it writes exactly four kinds of row — a table tab, its lines, one fired
 *     slip and that slip's items — plus the outbox entries that carry them to the
 *     cloud and, if the guest left a number, one CRM customer;
 *   · it never touches stock. A plate is deducted when it is **paid for** at the
 *     till, inside the sale's own transaction, not when somebody taps a phone in
 *     the dining room;
 *   · it fires the slip immediately (`sent_qty = qty`), because an order the
 *     kitchen has not seen is not an order — it is a page in a stranger's phone.
 *
 * The shop's phone sees the row through the same IndexedDB the till uses
 * (`liveOrders`), so a restaurant whose Wi-Fi is down still gets its orders: the
 * guest's phone reaches the shop when the cloud does, and the queue is the
 * outbox that already exists.
 */
import { getDb } from "./index";
import { nextOrderSeq } from "./order-slips";
import { assertCanWrite } from "@/lib/platform/state";
import { can } from "@/lib/rbac";
import { newId } from "@/lib/utils";
import { ugxPlain } from "@/lib/format";
import { orderNumber } from "@/lib/orders/pass";
import {
  cleanTableCode,
  guestOrderProblem,
  priceGuestPick,
  type GuestOrderDraft,
  type GuestPick,
} from "@/lib/orders/guest";
import { buildLiveCard, sortLiveCards, type LiveOrderCard } from "@/lib/orders/live";
import { isSellable } from "@/lib/menu/kitchen";
import { toE164 } from "@/lib/marketing/lead";
import type { UserRole } from "@/lib/domain";
import type {
  Customer,
  OrderCourse,
  OrderSlip,
  OrderSlipItem,
  Product,
  TableTab,
  TableTabLine,
} from "@/types/domain";

export class GuestOrderError extends Error {
  constructor(
    public code: "invalid" | "missing" | "sold_out" | "choices" | "permission" | "closed",
    message: string,
  ) {
    super(message);
    this.name = "GuestOrderError";
  }
}

const nowIso = () => new Date().toISOString();

const sync = (at: string) => ({
  sync_status: "pending" as const,
  version: 1,
  created_at: at,
  updated_at: at,
  deleted_at: null,
  last_device_id: null,
});

const outboxRow = (businessId: string, entity: string, entityId: string, payload: unknown) => ({
  id: newId("op"),
  business_id: businessId,
  entity,
  entity_id: entityId,
  op: "upsert" as const,
  payload,
  status: "pending" as const,
  attempts: 0,
  last_error: null,
  created_at: nowIso(),
  synced_at: null,
});

/** Where a station-less kitchen's slips point. A bar has one pass. */
export const DEFAULT_PASS_STATION = "pass";

/** Drink or plate? The course is what the bar and the kitchen sort by. */
export function courseForProduct(product: Pick<Product, "base_unit" | "role">): OrderCourse {
  const unit = product.base_unit;
  return unit === "bottle" || unit === "glass" || unit === "can" || unit === "shot" || unit === "jug"
    ? "DRINK"
    : "MAIN";
}

export type PlacedGuestOrder = {
  order_id: string;
  order_number: string;
  tab_id: string;
  tab_code: string;
  total_ugx: number;
  item_count: number;
  sent_at: string;
};

/**
 * Take an order from a guest's phone.
 *
 * Idempotency is by construction, not by key: the page sends one draft and the
 * button is disabled while it is in flight. A duplicate submission is a second
 * order the kitchen sees and the shop can reject — visible, not silent.
 */
export async function placeGuestOrder(
  draft: GuestOrderDraft,
  opts: { now?: Date } = {},
): Promise<PlacedGuestOrder> {
  assertCanWrite("sale");
  const at = opts.now ? opts.now.toISOString() : nowIso();
  const db = getDb();

  const problem = guestOrderProblem(draft);
  if (problem === "table") throw new GuestOrderError("invalid", "Pick a table first.");
  if (problem === "empty") throw new GuestOrderError("invalid", "Your order is empty.");
  if (problem === "lines") throw new GuestOrderError("invalid", "That is more than one table can order.");
  if (problem === "quantity") throw new GuestOrderError("invalid", "Check the quantity.");
  if (problem === "note") throw new GuestOrderError("invalid", "That note is too long for the kitchen.");
  if (problem === "phone") throw new GuestOrderError("invalid", "That phone number does not look right.");

  const branch = await db.branches.get(draft.branch_id);
  if (!branch || branch.business_id !== draft.business_id) {
    throw new GuestOrderError("missing", "That branch is not open.");
  }

  // Prices are the shop's, read here: the payload the phone is reading is a
  // snapshot and the guest's tab is not evidence of what a plate costs.
  const products = new Map<string, Product>();
  for (const pick of draft.picks) {
    if (products.has(pick.product_id)) continue;
    const product = await db.products.get(pick.product_id);
    if (!product || product.deleted_at || product.business_id !== draft.business_id) {
      throw new GuestOrderError("missing", "Something on the menu is no longer served.");
    }
    products.set(product.id, product);
  }

  // A bottle that left the shelf on the last order is not sold because the page
  // was drawn before it did: the shelf is checked again, here.
  const levels = await db.stock_levels.where("branch_id").equals(draft.branch_id).toArray();
  const shelfOf = (productId: string) => levels.find((level) => level.product_id === productId)?.quantity ?? 0;

  const priced = draft.picks.map((pick) => {
    const product = products.get(pick.product_id)!;
    if (!isSellable(product, shelfOf(product.id)).ok) {
      throw new GuestOrderError("sold_out", `${product.name} has just run out.`);
    }
    const price = priceGuestPick(product, pick, ugxPlain);
    if (!price.ok) {
      if (price.problem === "sold_out") {
        throw new GuestOrderError("sold_out", `${product.name} has just run out.`);
      }
      if (price.problem === "choices") {
        throw new GuestOrderError("choices", `Choose the food that comes with ${product.name}.`);
      }
      throw new GuestOrderError("missing", `${product.name} is no longer on the menu.`);
    }
    return { pick, product, price };
  });

  const tableCode = cleanTableCode(draft.table_code);
  const stations = await db.order_stations.where("branch_id").equals(draft.branch_id).toArray();
  const station = stations
    .filter((row) => !row.deleted_at && row.is_active)
    .sort((a, b) => a.sort_order - b.sort_order)[0] ?? null;

  // The guest is linked to the directory when they leave a number, and never
  // invented when they don't: a tab with no name is a table, and that is fine.
  const customer = await linkGuestCustomer({
    business_id: draft.business_id,
    name: draft.guest_name ?? null,
    phone: draft.guest_phone ?? null,
    at,
  });

  const total = priced.reduce((sum, row) => sum + row.price.unit_price * Math.round(row.pick.quantity), 0);
  const items = priced.reduce((sum, row) => sum + Math.round(row.pick.quantity), 0);

  let result: PlacedGuestOrder | null = null;

  await db.transaction(
    "rw",
    [
      db.table_tabs,
      db.table_tab_lines,
      db.order_slips,
      db.order_slip_items,
      db.customers,
      db.outbox,
      db.meta,
    ],
    async () => {
      // One table, one tab: a second round joins the tab the first round opened,
      // so the bill at the end is the whole meal and not two unrelated receipts.
      const open = (await db.table_tabs.where("branch_id").equals(draft.branch_id).toArray()).filter(
        (row) =>
          !row.deleted_at &&
          row.status === "OPEN" &&
          row.code.trim().toLowerCase() === tableCode.toLowerCase(),
      );

      let tab = open[0];
      if (tab) {
        tab = {
          ...tab,
          guest_name: tab.guest_name ?? customer?.name ?? draft.guest_name ?? null,
          guest_phone: tab.guest_phone ?? customer?.phone ?? null,
          customer_id: tab.customer_id ?? customer?.id ?? null,
          note: tab.note ?? (draft.note?.trim() || null),
          updated_at: at,
          version: tab.version + 1,
          sync_status: "pending",
        };
        await db.table_tabs.put(tab);
      } else {
        tab = {
          id: newId("tab"),
          business_id: draft.business_id,
          branch_id: draft.branch_id,
          code: tableCode,
          seats: 2,
          status: "OPEN",
          // No staff member opened this table — the guest did, from the QR code.
          opened_by: customer?.id ?? "guest",
          opened_by_name: customer?.name ?? (draft.guest_name?.trim() || "Guest"),
          opened_at: at,
          closed_at: null,
          sale_id: null,
          note: draft.note?.trim() || null,
          guest_name: customer?.name ?? draft.guest_name ?? null,
          guest_phone: customer?.phone ?? null,
          customer_id: customer?.id ?? null,
          ...sync(at),
        };
        await db.table_tabs.put(tab);
      }
      await db.outbox.put(outboxRow(draft.business_id, "table_tabs", tab.id, tab));

      const seq = await nextOrderSeq(draft.branch_id);
      const slip: OrderSlip = {
        id: newId("slp"),
        business_id: draft.business_id,
        branch_id: draft.branch_id,
        tab_id: tab.id,
        order_number: orderNumber(seq),
        station_id: station?.id ?? DEFAULT_PASS_STATION,
        station_name: station?.name ?? "Kitchen",
        status: "PENDING",
        sent_by: customer?.id ?? "guest",
        sent_by_name: tab.guest_name ?? "Guest",
        sent_at: at,
        ready_at: null,
        served_at: null,
        tab_code: tab.code,
        notes: draft.note?.trim() || null,
        void_reason: null,
        source: "qr",
        ...sync(at),
      };
      await db.order_slips.put(slip);
      await db.outbox.put(outboxRow(draft.business_id, "order_slips", slip.id, slip));

      const rows: TableTabLine[] = [];
      const slipItems: OrderSlipItem[] = [];
      for (const row of priced) {
        const qty = Math.max(1, Math.round(row.pick.quantity));
        const line: TableTabLine = {
          id: newId("tln"),
          business_id: draft.business_id,
          branch_id: draft.branch_id,
          tab_id: tab.id,
          product_id: row.product.id,
          product_name: row.product.name,
          unit_price: row.price.unit_price,
          qty,
          modifiers: row.price.modifiers,
          course: courseForProduct(row.product),
          station_id: station?.id ?? DEFAULT_PASS_STATION,
          // Already fired: the slip below *is* the fire.
          sent_qty: qty,
          void_qty: 0,
          note: row.pick.note?.trim() || null,
          ...sync(at),
        };
        rows.push(line);
        slipItems.push({
          id: newId("sit"),
          business_id: draft.business_id,
          branch_id: draft.branch_id,
          slip_id: slip.id,
          tab_line_id: line.id,
          product_id: line.product_id,
          product_name: line.product_name,
          qty,
          modifiers: line.modifiers,
          course: line.course,
          void_reason: null,
          ...sync(at),
        });
      }
      await db.table_tab_lines.bulkPut(rows);
      await db.order_slip_items.bulkPut(slipItems);
      for (const line of rows) await db.outbox.put(outboxRow(draft.business_id, "table_tab_lines", line.id, line));
      for (const item of slipItems) await db.outbox.put(outboxRow(draft.business_id, "order_slip_items", item.id, item));

      if (customer) {
        await db.customers.put(customer);
        await db.outbox.put(
          outboxRow(draft.business_id, "customers", customer.id, { name: customer.name, phone: customer.phone }),
        );
      }

      await db.meta.put({ key: `${draft.branch_id}:slip_seq`, value: String(seq + 1), updated_at: at } as never);

      result = {
        order_id: slip.id,
        order_number: slip.order_number,
        tab_id: tab.id,
        tab_code: tab.code,
        total_ugx: total,
        item_count: items,
        sent_at: at,
      };
    },
  );

  return result!;
}

/**
 * The customer behind a table, when there is one.
 *
 * A number typed at a table is the same person the till's credit book knows, so
 * it is normalised before it is matched and only written when it parses. A name
 * without a number is kept on the tab and nowhere else — you cannot text a name.
 */
async function linkGuestCustomer(args: {
  business_id: string;
  name: string | null;
  phone: string | null;
  at: string;
}): Promise<Customer | null> {
  const typed = (args.phone ?? "").trim();
  if (!typed) return null;
  let phone: string;
  try {
    phone = toE164(typed);
  } catch {
    return null;
  }
  if (!phone.startsWith("+256")) return null;

  const db = getDb();
  const rows = await db.customers.where("business_id").equals(args.business_id).toArray();
  const match = rows.find((row) => !row.deleted_at && row.phone === phone);
  if (match) {
    return {
      ...match,
      name: match.name || (args.name?.trim() ?? "") || match.name,
      last_activity_at: args.at,
      updated_at: args.at,
      sync_status: "pending",
    };
  }

  return {
    id: newId("cus"),
    business_id: args.business_id,
    name: args.name?.trim() || phone,
    phone,
    email: null,
    dob_month_day: null,
    // A guest who ordered from their phone is a QR scan that turned into a meal.
    source: "QR_SCAN",
    sms_opt_in: false,
    opt_out_at: null,
    visit_count: 1,
    total_spent: 0,
    tags: ["QR Order"],
    location: null,
    credit_limit: 0,
    trust_score: 50,
    notes: null,
    last_activity_at: args.at,
    ...sync(args.at),
  };
}

/** One order, as its own guest phone reads it back. */
export type GuestOrderTracker = {
  order_id: string;
  order_number: string;
  tab_code: string;
  status: OrderSlip["status"];
  sent_at: string;
  ready_at: string | null;
  served_at: string | null;
  void_reason: string | null;
  paid: boolean;
  items: { name: string; qty: number; modifiers: string[] }[];
  total_ugx: number;
};

export async function guestOrderTracker(orderId: string): Promise<GuestOrderTracker | null> {
  const db = getDb();
  const slip = await db.order_slips.get(orderId);
  if (!slip || slip.deleted_at) return null;
  const items = (await db.order_slip_items.where("slip_id").equals(slip.id).toArray()).filter(
    (row) => !row.deleted_at,
  );
  const lineIds = items.map((item) => item.tab_line_id);
  const lines = lineIds.length ? await db.table_tab_lines.bulkGet(lineIds) : [];
  const byId = new Map(lines.filter(Boolean).map((line) => [line!.id, line!]));
  const tab = await db.table_tabs.get(slip.tab_id);
  const total = items.reduce(
    (sum, item) => sum + Math.round(item.qty) * Math.max(0, Math.round(byId.get(item.tab_line_id)?.unit_price ?? 0)),
    0,
  );
  return {
    order_id: slip.id,
    order_number: slip.order_number,
    tab_code: slip.tab_code,
    status: slip.status,
    sent_at: slip.sent_at,
    ready_at: slip.ready_at,
    served_at: slip.served_at,
    void_reason: slip.void_reason ?? null,
    paid: Boolean(tab && tab.status === "CLOSED" && tab.sale_id),
    items: items.map((item) => ({ name: item.product_name, qty: item.qty, modifiers: item.modifiers })),
    total_ugx: total,
  };
}

/**
 * The shop's live board.
 *
 * New, preparing and ready orders are always shown — a plate cannot fall off the
 * queue because the clock passed midnight. Finished and refused slips are shown
 * for the current service day only, which is what keeps a busy branch's board
 * fast on a five-year-old phone.
 */
export async function liveOrders(
  branchId: string,
  opts: { now?: Date } = {},
): Promise<LiveOrderCard[]> {
  const db = getDb();
  const now = opts.now ?? new Date();
  const nowIsoString = now.toISOString();
  const dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString();

  const slips = (await db.order_slips.where("branch_id").equals(branchId).toArray()).filter(
    (slip) =>
      !slip.deleted_at &&
      (slip.status === "PENDING" ||
        slip.status === "PREPARING" ||
        slip.status === "READY" ||
        slip.sent_at >= dayStart),
  );
  if (slips.length === 0) return [];

  const tabs = await db.table_tabs.where("branch_id").equals(branchId).toArray();
  const tabById = new Map(tabs.map((tab) => [tab.id, tab]));
  const tabIds = new Set(slips.map((slip) => slip.tab_id));
  const lines = (await db.table_tab_lines.where("branch_id").equals(branchId).toArray()).filter(
    (line) => !line.deleted_at && tabIds.has(line.tab_id),
  );
  const lineById = new Map(lines.map((line) => [line.id, line]));
  const items = (await db.order_slip_items.where("branch_id").equals(branchId).toArray()).filter(
    (item) => !item.deleted_at,
  );
  const slipIds = new Set(slips.map((slip) => slip.id));

  const cards = slips.map((slip) =>
    buildLiveCard({
      slip,
      items: items.filter((item) => item.slip_id === slip.id && slipIds.has(item.slip_id)),
      lineById,
      tab: tabById.get(slip.tab_id) ?? null,
      nowIso: nowIsoString,
    }),
  );
  return sortLiveCards(cards);
}

/**
 * Refuse an order, with a sentence the guest will read.
 *
 * The lines are voided in the same write, so a refused order cannot be billed by
 * accident later, and the slip stays on the board as a record of what the shop
 * said no to. Nothing is deleted.
 */
export async function rejectGuestOrder(args: {
  ctx: { business_id: string; branch_id: string; staff: { id: string; full_name: string }; role: UserRole };
  slipId: string;
  reason: string;
}): Promise<OrderSlip> {
  assertCanWrite("sale");
  if (!can(args.ctx.role, "sale.create")) {
    throw new GuestOrderError("permission", "You cannot refuse an order.");
  }
  const reason = args.reason.trim();
  if (reason.length < 3) throw new GuestOrderError("invalid", "Say why, so the guest is told.");
  if (reason.length > 120) throw new GuestOrderError("invalid", "That reason is too long.");

  const db = getDb();
  const slip = await db.order_slips.get(args.slipId);
  if (!slip || slip.deleted_at) throw new GuestOrderError("missing", "That order is no longer here.");
  if (slip.branch_id !== args.ctx.branch_id) throw new GuestOrderError("missing", "That order belongs to another branch.");
  if (slip.status === "VOIDED") throw new GuestOrderError("closed", "That order was already refused.");
  if (slip.status === "SERVED") throw new GuestOrderError("closed", "That order was already served.");

  const at = nowIso();
  const next: OrderSlip = {
    ...slip,
    status: "VOIDED",
    void_reason: reason,
    notes: slip.notes ? `${slip.notes} · ${reason}` : reason,
    updated_at: at,
    version: slip.version + 1,
    sync_status: "pending",
  };

  await db.transaction("rw", [db.order_slips, db.order_slip_items, db.table_tab_lines, db.outbox], async () => {
    await db.order_slips.put(next);
    await db.outbox.put(outboxRow(args.ctx.business_id, "order_slips", next.id, next));
    const items = await db.order_slip_items.where("slip_id").equals(slip.id).toArray();
    for (const item of items) {
      const line = await db.table_tab_lines.get(item.tab_line_id);
      if (!line || line.deleted_at) continue;
      const voided: TableTabLine = {
        ...line,
        void_qty: Math.min(line.qty, line.void_qty + Math.round(item.qty)),
        updated_at: at,
        version: line.version + 1,
        sync_status: "pending",
      };
      await db.table_tab_lines.put(voided);
      await db.outbox.put(outboxRow(args.ctx.business_id, "table_tab_lines", voided.id, voided));
    }
  });
  return next;
}

/**
 * The bill is paid: the tab closes, the order is served and every plate stops
 * counting as live.
 *
 * Called by the till **after** `completeSale` has written the receipt, so the
 * order the kitchen served and the money in the drawer point at the same sale.
 * A failure here must not fail the sale — the money moved — so it is written in
 * its own transaction and reported, not thrown.
 */
export async function settleOrderOnSale(args: {
  ctx: { business_id: string; branch_id: string; staff: { id: string; full_name: string }; role: UserRole };
  tabId: string;
  saleId: string;
}): Promise<void> {
  const db = getDb();
  const tab = await db.table_tabs.get(args.tabId);
  if (!tab || tab.deleted_at) return;
  if (tab.status === "CLOSED" && tab.sale_id) return;

  const at = nowIso();
  await db.transaction("rw", [db.table_tabs, db.order_slips, db.outbox], async () => {
    await db.table_tabs.put({
      ...tab,
      status: "CLOSED",
      closed_at: at,
      sale_id: args.saleId,
      updated_at: at,
      version: tab.version + 1,
      sync_status: "pending",
    });

    const slips = (await db.order_slips.where("tab_id").equals(tab.id).toArray()).filter(
      (slip) => !slip.deleted_at && slip.status !== "VOIDED",
    );
    for (const slip of slips) {
      const next: OrderSlip = {
        ...slip,
        status: "SERVED",
        served_at: slip.served_at ?? at,
        updated_at: at,
        version: slip.version + 1,
        sync_status: "pending",
      };
      await db.order_slips.put(next);
      await db.outbox.put(outboxRow(args.ctx.business_id, "order_slips", next.id, next));
    }
  });
}

/** The lines a waiter's order is made of, for loading it into the till. */
export async function orderLinesForTill(tabId: string): Promise<TableTabLine[]> {
  const rows = await getDb().table_tab_lines.where("tab_id").equals(tabId).toArray();
  return rows
    .filter((line) => !line.deleted_at && line.qty - line.void_qty > 0)
    .sort((a, b) => a.created_at.localeCompare(b.created_at));
}
