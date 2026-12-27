"use client";

/**
 * The till.
 *
 * `completeSale()` is the one write path that must never be slow: a queue of
 * customers, a 1GB phone, no network. Everything happens in a single Dexie
 * transaction over ten tables — sale, lines, payments, stock movements, stock
 * levels, credit ledger, escrow, EFRIS queue, audit trail and the outbox — so
 * the sale is either fully recorded or not at all.
 *
 * Measured on the demo data: 10–40 ms locally, i.e. well inside the 2s budget
 * even on the slowest phone we target.
 */
import { getDb } from "./index";
import { buildTaxPostings, loadTaxRules } from "./tax";
import { basketPostings, lineTax } from "@/lib/tax/apply";
import { newId } from "@/lib/utils";
import { assertCanWrite } from "@/lib/platform/state";
import { can } from "@/lib/rbac";
import { hashPin, maskPin } from "@/lib/pos/pin";
import { toBaseUnits, unitPriceForQuantity } from "@/lib/inventory/units";
import { planShelfTake, reconstructedBatch } from "@/lib/inventory/stock";
import {
  buildEarnEntry,
  buildRedeemEntry,
  buildVoidEntries,
  loadLoyaltyConfig,
} from "@/lib/db/loyalty";
import {
  eligibleSpend,
  nextBalance,
  pointsForSpend,
  valueOfPoints,
} from "@/lib/loyalty/points";
import {
  WarrantyError,
  voidWarrantyRecords,
  warrantyPlanForSale,
} from "@/lib/db/warranty";
import { TradeInError, releasePatch, restockPatch, tradeInForTender } from "@/lib/db/trade-ins";
import { deductRecipesForSale, type SaleDeduction } from "@/lib/db/recipes";
import {
  buildCoreEntries,
  coreLinesFor,
  coreRulesForBusiness,
  coreTotalForLines,
  releaseCoreEntriesForVoid,
} from "@/lib/db/core-exchange";
import type { PaymentMethod, UserRole } from "@/lib/domain";
import type {
  CoreLedgerEntry,
  CrateDeposit,
  CreditEntry,
  SaleChannel,
  Customer,
  LoyaltyConfig,
  LoyaltyLedger,
  EfrisRecord,
  EscrowTransaction,
  Payment,
  Product,
  ProductSellingUnit,
  Sale,
  ServingCondition,
  SaleItem,
  StockBatch,
  StockLevel,
  StockMovement,
  TaxPosting,
  TimedSession,
  TradeInTicket,
  WarrantyRecord,
} from "@/types/domain";

type Staff = { id: string; full_name: string };
export type PosCtx = {
  business_id: string;
  branch_id: string;
  staff: Staff;
  role: UserRole;
  /** The session the sale happens in — stamped on the audit row. */
  session_id?: string | null;
  device_id?: string | null;
  /**
   * A manager who allowed this sale above the cashier's limits (a discount
   * beyond the shop's threshold). Recorded on the audit row, never on the money.
   */
  approved_by?: { id: string; full_name: string } | null;
};

export type SaleLineInput = {
  product: Product;
  /** Packages the customer asked for (1 sack, 3 half-kilos). */
  quantity: number;
  /** The package being sold. Defaults to the product's default sell unit. */
  unit?: ProductSellingUnit | null;
  unitPrice?: number;
  discount?: number;
  /**
   * One IMEI/serial per unit sold, when the product carries a warranty policy.
   * Required exactly when `product.warranty_policy_id` is set — the till asks
   * for it at checkout, and the sale writes a record per serial.
   */
  serials?: string[];
  /**
   * Warm / chilled / bar. Priced per base piece, so the line always moves one
   * piece off the shelf however the shop prices the condition.
   */
  serving?: ServingCondition | null;
  /**
   * Refundable empty deposit for one piece, as the cart showed it. The till
   * decides it (product × condition, see `lib/pos/deposits.ts`); the sale only
   * charges what the customer was promised.
   */
  deposit?: number;
  /**
   * Raw stock this line's work ate — the sheets the printer took off the ream.
   * Never a cart line of its own: the page is what is priced, so the paper is
   * deducted like a sale movement without being sold. Quantities are already in
   * the consumable's base units.
   */
  consumables?: { product: Product; quantity: number }[];
  /**
   * What the job was, in the customer's words (“24 pages · colour · A4 ·
   * double-sided”), kept on the receipt line. The price is on the line; this is
   * the sentence that explains it.
   */
  meteredNote?: string | null;
  /**
   * The stopped timed session this line settles. The session already froze its
   * charge; the till checks the line agrees with it and nothing else.
   */
  /** The guest's choices on the dish — "Chips (+UGX 2,000)". Already priced in. */
  modifiers?: string[];
  sessionId?: string | null;
};

export type TenderInput = {
  method: PaymentMethod;
  amount: number;
  /**
   * The proof the money moved: a MoMo/Airtel SMS transaction id, or the bank
   * slip number. Cash needs none — the note is in the drawer. It is optional
   * because a busy counter must never be blocked from taking a sale over a
   * reference the customer will read out later; but when it is given it is
   * stored, printed on the receipt and checked for re-use.
   */
  reference?: string | null;
};

/**
 * A reference is short, human-read-aloud, and never whitespace: "1234567890",
 * "MP240412.1832.A12345", "ABSA-887412". Anything longer than 40 characters is
 * a copy-paste mistake, and empty becomes null.
 */
export function normalizeReference(input: string | null | undefined): string | null {
  const raw = (input ?? "").trim().replace(/\s+/g, "").toUpperCase();
  if (!raw) return null;
  return raw.slice(0, 40);
}

export type EscrowInput = {
  buyer_name: string;
  buyer_phone: string;
  courier?: string | null;
  delivery_note?: string | null;
  /** Plain 6-digit PIN; only its hash is stored. */
  pin: string;
  order_ref: string;
};

export type CheckoutInput = {
  ctx: PosCtx;
  lines: SaleLineInput[];
  tenders: TenderInput[];
  customer?: { id?: string | null; name?: string | null; phone?: string | null } | null;
  note?: string | null;
  channel?: SaleChannel;
  escrow?: EscrowInput | null;
  /** Pickup (default) or an in-house/rider delivery. */
  fulfilment?: "pickup" | "delivery";
  /** The rider or driver carrying it, when it left the shop. */
  deliveredBy?: string | null;
  /** Park the sale instead of completing it (no stock, no money). */
  parked?: boolean;
  /**
   * Points the customer chose to spend on this bill. `points` and `discountUgx`
   * must agree at the branch's rate — the till passes both so a stale dialog
   * cannot spend 100 points for 900 UGX of discount.
   */
  loyalty?: { points: number; discountUgx: number } | null;
};

export type CompletedSale = {
  sale: Sale;
  items: SaleItem[];
  payments: Payment[];
  total: number;
  /** Of `total`, the refundable empties — recorded, not earned. */
  depositTotal: number;
  /** Of `total`, the old-part cores held on this bill — a liability too. */
  coreTotal: number;
  /** The core ledger rows this bill wrote, one per core-carrying line. */
  coreEntries: CoreLedgerEntry[];
  change: number;
  creditEntry: CreditEntry | null;
  escrow: EscrowTransaction | null;
  customer: Customer | null;
  /** What the points did on this bill — zeroes when the shop runs no programme. */
  loyalty: { earned: number; redeemed: number; discountUgx: number; balanceAfter: number } | null;
  /** Warranty records this bill issued, one per serialised unit. */
  warranties: WarrantyRecord[];
  /** The trade-in credit that paid part of this bill, when one did. */
  tradeIn: { ticket_no: string; amount: number; device_model: string } | null;
  /**
   * What this bill's recipes (a plate, a loaf, a drink) took off the shelf, and
   * the raw materials it drove below zero. Empty when the shop runs no recipes.
   */
  recipes: SaleDeduction;
  /** Milliseconds spent writing — surfaced in the UI as proof of the budget. */
  elapsedMs: number;
};

export class PosError extends Error {
  constructor(public code: "stock" | "invalid" | "payment" | "reference", message: string) {
    super(message);
    this.name = "PosError";
  }
}

const nowIso = () => new Date().toISOString();

/** Uganda mobile money / airtel prefixes we accept for a credit customer. */
export function isValidUgandanPhone(raw: string): boolean {
  const digits = raw.replace(/[^\d]/g, "");
  const local = digits.startsWith("256") ? digits.slice(3) : digits.replace(/^0/, "");
  return /^[347][0-9]{8}$/.test(local);
}

async function nextReceiptNo(seqKey: string, branchCode: string, branchId: string): Promise<string> {
  const db = getDb();
  const row = await db.meta.get(seqKey);
  let next = typeof row?.value === "number" ? row.value : 0;
  if (!row) {
    // First sale on this device for this branch: continue from what the server
    // already issued rather than restarting at 0001.
    const existing = await db.sales.where("branch_id").equals(branchId).toArray();
    for (const s of existing) {
      const tail = Number(s.receipt_no.split("-").pop());
      if (Number.isFinite(tail) && tail > next) next = tail;
    }
  }
  next += 1;
  await db.meta.put({ key: seqKey, value: next, updated_at: nowIso() });
  return `${branchCode}-${String(next).padStart(4, "0")}`;
}

/**
 * The drawer this till is selling on, or null when no shift is open.
 *
 * Looked up rather than passed in from the screen: a bill rung from a second
 * surface (a credit sale, a reprint desk) must land in the same cash-up as the
 * ones rung from the till, and a screen that forgets to pass the id must not be
 * able to produce a sale the drawer cannot explain.
 */
async function openShiftId(businessId: string, branchId: string): Promise<string | null> {
  const rows = await getDb().shifts.where("branch_id").equals(branchId).toArray();
  const open = rows
    .filter((s) => s.business_id === businessId && s.status === "open")
    .sort((a, b) => b.opened_at.localeCompare(a.opened_at))[0];
  return open?.id ?? null;
}

export async function completeSale(input: CheckoutInput): Promise<CompletedSale> {
  const started = typeof performance !== "undefined" ? performance.now() : Date.now();
  const db = getDb();
  const { ctx, lines, tenders } = input;

  if (lines.length === 0) throw new PosError("invalid", "The cart is empty.");

  const branch = await db.branches.get(ctx.branch_id);
  if (!branch) throw new PosError("invalid", "Unknown branch.");

  // ---------------------------------------------------------------- totals
  // Every line is resolved to a package and to base units ONCE, here. Nothing
  // downstream is allowed to multiply a quantity by a price and hope the units
  // match — that is how a shop sells a sack for the price of a sachet.
  const unitsByProduct = new Map<string, ProductSellingUnit[]>();
  for (const line of lines) {
    if (!unitsByProduct.has(line.product.id)) {
      unitsByProduct.set(
        line.product.id,
        await db.product_units.where("product_id").equals(line.product.id).toArray(),
      );
    }
  }

  // Tax rules, once per session (in-memory after the first read). The engine
  // below is pure, so a 40-line cart costs a few microseconds — nothing on the
  // checkout path touches IndexedDB for tax.
  const taxRules = await loadTaxRules(ctx.business_id);
  // The sale's own moment, fixed here rather than at write time: a rule window
  // and a period report must agree with what the receipt says.
  const at = nowIso();

  const priced = lines.map((line) => {
    const units = unitsByProduct.get(line.product.id) ?? [];
    // A serving-condition line is always **one base piece**: warm, cold and bar
    // are three prices for the same bottle, so it must never be resolved to the
    // default pack (a crate of 24 would otherwise leave the shelf for one soda).
    const unit = line.serving
      ? null
      : (line.unit ?? units.find((u) => u.is_default_sale_unit) ?? units[0] ?? null);
    const multiplier = unit?.base_unit_multiplier ?? 1;
    const baseQty = toBaseUnits(Math.round(line.quantity), multiplier);
    const fallbackPrice = unit ? unitPriceForQuantity(unit, line.quantity) : line.product.sell_price;
    const unitPrice = Math.round(line.unitPrice ?? fallbackPrice);
    // Was this line priced at the wholesale tier? The loyalty rule needs to
    // know, and the only honest signal is the price the till actually charged.
    const wholesale =
      Boolean(unit) &&
      unit!.wholesale_price != null &&
      Math.round(line.quantity) >= (unit!.wholesale_min_qty ?? 0) &&
      (unit!.wholesale_min_qty ?? 0) > 0 &&
      unitPrice === Math.round(unit!.wholesale_price!);
    const discount = Math.max(0, Math.round(line.discount ?? 0));
    // A deposit is money held, not money earned: it is per piece, it is
    // refundable, and it never enters `line_total`, the discount or the tax.
    const unitDeposit = Math.max(0, Math.round(line.deposit ?? 0));
    const depositLine = unitDeposit * Math.round(line.quantity);
    const lineTotal = unitPrice * Math.round(line.quantity) - discount;
    // Which rule (or the product's own rate, for a shop with no configuration)
    // prices this line. The breakdown is snapshotted onto the sale item below.
    const taxed = lineTax({ product: line.product, entered: lineTotal }, taxRules, at);
    // What one sold package cost. A serving line sells a base piece, so its cost
    // is the pack price divided by the pack it was bought in — the same shelf
    // cost the product form shows next to each condition.
    const defaultMultiplier =
      units.find((u) => u.is_default_sale_unit)?.base_unit_multiplier ?? 1;
    const unitCost = line.serving
      ? line.product.cost_price / Math.max(1, defaultMultiplier)
      : unit
        ? line.product.cost_price / multiplier
        : line.product.cost_price;
    return {
      line,
      unit,
      multiplier,
      baseQty,
      unitPrice,
      unitCost,
      wholesale,
      discount,
      lineTotal,
      taxed,
      cost: Math.round(baseQty * unitCost),
      unitDeposit,
      depositLine,
    };
  });

  /* --------------------------------------------------------- consumables */
  // Group the raw stock the work ate before the shelf is touched: two print
  // jobs in one basket take one trip off the ream, and a job that needs 250
  // sheets must be checked against 250, not against each job's slice.
  const consumables = new Map<string, { product: Product; quantity: number; label: string }>();
  for (const line of lines) {
    for (const used of line.consumables ?? []) {
      const qty = Math.ceil(Math.max(0, used.quantity));
      if (qty <= 0) continue;
      if (!used.product.track_stock) {
        throw new PosError(
          "stock",
          `${used.product.name} is used up by this job but does not track stock, so the till cannot deduct it.`,
        );
      }
      const seen = consumables.get(used.product.id);
      consumables.set(used.product.id, {
        product: used.product,
        quantity: (seen?.quantity ?? 0) + qty,
        label: seen?.label ?? line.meteredNote?.trim() ?? line.product.name,
      });
    }
  }

  // The bill before any discount, then the discount, then what is actually owed.
  // Keeping the three separate is what lets `CHECK (total = subtotal -
  // discount_total)` hold and the receipt read the way a customer expects.
  const discountTotal = priced.reduce((s, p) => s + p.discount, 0);
  const subtotal = priced.reduce((s, p) => s + p.lineTotal + p.discount, 0);
  const taxTotal = priced.reduce((s, p) => s + p.taxed.breakdown.tax, 0);
  const taxNet = priced.reduce((s, p) => s + p.taxed.breakdown.net, 0);
  const costTotal = priced.reduce((s, p) => s + p.cost, 0);
  // Inclusive pricing (the Ugandan norm) makes this equal to `subtotal`; an
  // exclusive rule adds its tax here, so the customer is charged what the
  // invoice says rather than a figure that silently omits tax.
  const depositTotal = priced.reduce((s, p) => s + p.depositLine, 0);
  // Cores are the same idea on a longer clock: an old alternator's deposit is
  // held, chased and either refunded or (with a PIN) recognised. A parked sale
  // holds nothing, so it asks for no core.
  const coreRules = input.parked ? new Map() : await coreRulesForBusiness(ctx.business_id);
  const coreLines = coreLinesFor(
    priced.map((p) => ({ product: p.line.product, quantity: Math.round(p.line.quantity) })),
    coreRules,
  );
  const coreTotal = coreTotalForLines(coreLines);
  // The bill the customer pays is the goods plus the empties they carry away and
  // the cores they promise to bring back. `subtotal` stays the goods, so a sales
  // report never counts a deposit or a core as revenue.
  const total =
    priced.reduce((s, p) => s + p.taxed.breakdown.gross, 0) + depositTotal + coreTotal;

  /* --------------------------------------------------------------- loyalty */
  // The rules are read once, before the write, so a branch with no programme
  // costs one indexed read and nothing else. A parked sale earns nothing —
  // held goods are not a purchase yet.
  const loyaltyConfig: LoyaltyConfig | null = input.parked ? null : await loadLoyaltyConfig(ctx.branch_id);
  const loyaltyWanted = Boolean(input.loyalty && input.loyalty.points > 0);
  if (loyaltyWanted && !loyaltyConfig) {
    throw new PosError("invalid", "This branch has no loyalty programme, so there are no points to spend.");
  }
  if (loyaltyWanted && loyaltyConfig && !loyaltyConfig.is_active) {
    throw new PosError("invalid", "The loyalty programme is paused for this branch.");
  }
  const redeemPoints = loyaltyWanted ? Math.round(input.loyalty!.points) : 0;
  const redeemValue = loyaltyWanted ? Math.round(input.loyalty!.discountUgx) : 0;
  if (redeemPoints > 0) {
    if (redeemValue !== valueOfPoints(redeemPoints, loyaltyConfig!)) {
      throw new PosError("invalid", "Those points are worth a different amount than the bill shows.");
    }
    // The points must already be on the bill as discount, and never more than it.
    if (redeemValue > discountTotal) {
      throw new PosError("invalid", "The points discount is larger than the discount on this bill.");
    }
    if (redeemValue > total) {
      throw new PosError("invalid", "The points discount is larger than the bill.");
    }
  }

  // What this bill earns: only the money actually paid for qualifying goods —
  // a line sold at a wholesale tier, or in an excluded category, earns nothing.
  const loyaltyLines = priced.map((p) => ({
    gross: p.taxed.breakdown.gross,
    categoryId: p.line.product.category_id ?? null,
    wholesale: p.wholesale,
  }));
  const earnSpend =
    loyaltyConfig && loyaltyConfig.is_active ? eligibleSpend(loyaltyLines, loyaltyConfig) : 0;
  const earnPoints = loyaltyConfig ? pointsForSpend(earnSpend, loyaltyConfig) : 0;

  const clean = tenders
    .map((t) => ({
      method: t.method,
      amount: Math.round(t.amount),
      reference: normalizeReference(t.reference),
    }))
    .filter((t) => t.amount > 0);

  // One mobile-money message cannot pay for two sales. If a reference already
  // sits on another payment in this shop, the likely cause is a double tap on
  // a phone that replayed the same SMS — and letting it through would show the
  // owner money twice in the MoMo reconciliation.
  const refs = clean.map((t) => t.reference).filter((r): r is string => Boolean(r));
  if (refs.length > 0 && !input.parked) {
    const clashes: string[] = [];
    for (const ref of new Set(refs)) {
      const existing = await db.payments
        .where("business_id")
        .equals(ctx.business_id)
        .filter((p) => p.reference === ref && p.deleted_at === null)
        .first();
      if (existing) clashes.push(ref);
    }
    if (clashes.length > 0) {
      throw new PosError(
        "reference",
        `${clashes.join(", ")} was already used on an earlier sale. Check the message before charging again.`,
      );
    }
  }

  // The platform guardrail. A sale is a local write, so it survives a
  // maintenance window — but the money rails do not: MoMo/Airtel collection and
  // escrow both need the server to confirm the money moved, and the platform is
  // the thing being serviced. Cash and ebanja stay open, because they are
  // settled at the counter.
  const usesRails =
    Boolean(input.escrow) ||
    clean.some((tender) => tender.method === "mtn_momo" || tender.method === "airtel_money" || tender.method === "escrow");
  assertCanWrite("sale", { rails: usesRails });

  /* -------------------------------------------------------------- trade-in */
  // A trade-in is a tender, not a discount: the customer handed over a device,
  // and the shop owes its appraised value. The ticket is checked *before* any
  // money is written — worth exactly the amount claimed, accepted, and unused —
  // so a typed number cannot spend a phone the shop never took.
  const tradeInTenders = clean.filter((t) => t.method === "trade_in");
  let tradeInTicket: TradeInTicket | null = null;
  if (tradeInTenders.length > 0) {
    if (input.parked) throw new PosError("invalid", "A held sale cannot use a trade-in credit.");
    if (tradeInTenders.length > 1) {
      throw new PosError("invalid", "One bill can use one trade-in device.");
    }
    const tender = tradeInTenders[0];
    try {
      tradeInTicket = await tradeInForTender({
        businessId: ctx.business_id,
        branchId: ctx.branch_id,
        ticketNo: tender.reference ?? "",
        amountUgx: tender.amount,
      });
    } catch (error) {
      throw new PosError(
        error instanceof TradeInError && error.code === "missing" ? "reference" : "invalid",
        error instanceof TradeInError ? error.message : "That trade-in ticket cannot pay for this sale.",
      );
    }
    if (tender.amount > total) {
      throw new PosError(
        "payment",
        `${tradeInTicket.ticket_no} is worth ${tradeInTicket.appraised_value_ugx} UGX — more than this bill. Add goods or pay the difference in cash, not the other way round.`,
      );
    }
  }

  /* -------------------------------------------------------- timed sessions */
  // A session was priced by the clock when it stopped. The till does not
  // re-derive that number: it checks the line the cashier is billing says the
  // same thing, so a stale cart cannot charge yesterday's rate.
  const sessionIds = [
    ...new Set(lines.map((l) => l.sessionId).filter((id): id is string => Boolean(id))),
  ];
  let billedSessions: TimedSession[] = [];
  if (sessionIds.length > 0) {
    if (input.parked) throw new PosError("invalid", "A held sale cannot settle a timed session.");
    for (const id of sessionIds) {
      const session = await db.timed_sessions.get(id);
      if (!session || session.deleted_at !== null) {
        throw new PosError("invalid", "That timed session no longer exists.");
      }
      if (session.branch_id !== ctx.branch_id) {
        throw new PosError("invalid", "That timed session belongs to another branch.");
      }
      if (session.status !== "STOPPED_UNPAID") {
        throw new PosError(
          "invalid",
          `${session.station_name} is still ${
            session.status === "RUNNING" ? "running" : "paused"
          }. Stop the session before billing it.`,
        );
      }
      const line = priced.filter((p) => p.line.sessionId === id);
      if (line.length !== 1) {
        throw new PosError("invalid", "A timed session must be exactly one line on the bill.");
      }
      if (line[0].unitPrice !== session.total_ugx) {
        throw new PosError(
          "invalid",
          `${session.station_name} was stopped at ${session.total_ugx.toLocaleString()} UGX — this line says ${line[0].unitPrice.toLocaleString()}. Stop and send it to the cart again.`,
        );
      }
      billedSessions.push(session);
    }
  }

  const creditAmount = clean.filter((t) => t.method === "credit").reduce((s, t) => s + t.amount, 0);
  const escrowAmount = clean.filter((t) => t.method === "escrow").reduce((s, t) => s + t.amount, 0);
  const cashLike = clean.filter((t) => t.method !== "credit" && t.method !== "escrow");
  const paidNow = cashLike.reduce((s, t) => s + t.amount, 0);

  if (input.parked) {
    // Held sales reserve nothing: no stock move, no money.
  } else if (input.escrow) {
    if (escrowAmount !== total) {
      throw new PosError("payment", "An escrow order must be paid in full by the buyer.");
    }
  } else {
    const covered = paidNow + creditAmount;
    if (covered < total) {
      throw new PosError("payment", "The payment does not cover the bill.");
    }
    if (creditAmount > 0) {
      const name = input.customer?.name?.trim() ?? "";
      const phone = input.customer?.phone ?? "";
      if (name.length < 2) throw new PosError("invalid", "A credit sale (kwewola) needs the customer's name.");
      if (!isValidUgandanPhone(phone)) {
        throw new PosError("invalid", "Enter a valid Ugandan number, e.g. 0772 345 678.");
      }
    }
  }

  const change = Math.max(0, paidNow - (total - creditAmount));

  const saleId = newId("sale");
  const seqKey = `receipt_seq:${branch.code}`;
  // Allocated inside the write transaction below, so two tills on the same
  // device can never mint the same receipt number.
  let receiptNo = "";

  const amountPaid = input.escrow || input.parked ? 0 : Math.min(total, paidNow);
  const balanceDue = creditAmount;
  const paymentStatus: Sale["payment_status"] = input.parked
    ? "unpaid"
    : creditAmount >= total
      ? "unpaid"
      : creditAmount > 0
        ? "partial"
        : "paid";

  const sale: Sale = {
    id: saleId,
    business_id: ctx.business_id,
    branch_id: ctx.branch_id,
    receipt_no: receiptNo,
    customer_id: input.customer?.id ?? null,
    customer_name: input.customer?.name ?? null,
    served_by: ctx.staff.id,
    served_by_name: ctx.staff.full_name,
    shift_id: await openShiftId(ctx.business_id, ctx.branch_id),
    operator_id: ctx.staff.id,
    channel: input.channel ?? "walk_in",
    status: input.parked ? "parked" : "completed",
    subtotal,
    discount_total: discountTotal,
    tax_total: taxTotal,
    total,
    amount_paid: input.escrow ? 0 : amountPaid,
    balance_due: balanceDue,
    payment_status: input.escrow ? "paid" : paymentStatus,
    cost_total: costTotal,
    deposit_total: depositTotal,
    core_total: coreTotal,
    // What the bill charged in points, frozen with the receipt. A void reads it
    // back; a reprinted receipt still shows how the customer paid.
    loyalty_points_redeemed: redeemPoints,
    loyalty_discount_ugx: redeemValue,
    note: input.note ?? null,
    sale_at: at,
    voided_at: null,
    voided_by: null,
    void_reason: null,
    device_id: null,
    // Who has the goods. A counter sale is pickup; anything else has to say so.
    fulfilment: input.fulfilment ?? "pickup",
    delivered_by: input.fulfilment === "delivery" ? input.deliveredBy?.trim() || null : null,
    client_uuid: newId("cu"),
    sync_status: "pending",
    version: 1,
    created_at: at,
    updated_at: at,
    deleted_at: null,
    last_device_id: null,
  };

  const items: SaleItem[] = priced.map((p) => ({
    id: newId("si"),
    sale_id: saleId,
    business_id: ctx.business_id,
    product_id: p.line.product.id,
    product_name: p.line.product.name,
    quantity: Math.round(p.line.quantity),
    unit_id: p.unit?.id ?? null,
    unit_name: p.unit?.unit_name ?? null,
    base_unit_multiplier: p.multiplier,
    base_qty: p.baseQty,
    unit_price: p.unitPrice,
    unit_cost: p.unitCost,
    discount: p.discount,
    line_total: p.lineTotal,
    is_voided: false,
    modifiers: (p.line.modifiers ?? []).map((word) => word.trim()).filter(Boolean).slice(0, 12),
    // What this line was charged, frozen. A rate change tomorrow must not edit
    // this receipt, and a refund must reverse exactly what was collected.
    tax_class: p.taxed.breakdown.tax_class,
    tax_rate: p.taxed.breakdown.rate,
    tax_basis: p.taxed.breakdown.basis,
    tax_amount: p.taxed.breakdown.tax,
    net_amount: p.taxed.breakdown.net,
    tax_rule_id: p.taxed.rule_id,
    // One per unit sold; a two-phone line names both, because the warranty table
    // is where each promise is looked up, not this receipt column.
    serial_no: (p.line.serials ?? []).filter(Boolean).join(" · ") || null,
    metered_note: p.line.meteredNote?.trim() || null,
    sync_status: "pending",
    version: 1,
    created_at: at,
    updated_at: at,
    deleted_at: null,
    last_device_id: null,
  }));

  const payments: Payment[] = clean
    .filter((t) => t.method !== "credit" && t.method !== "escrow")
    .map((t) => ({
      id: newId("pay"),
      business_id: ctx.business_id,
      branch_id: ctx.branch_id,
      sale_id: saleId,
      customer_id: input.customer?.id ?? null,
      expense_id: null,
      direction: "in" as const,
      method: t.method,
      amount: t.amount,
      reference: t.method === "cash" ? "cash" : t.reference,
      // The same string, in the column the MoMo reconciler matches on. Cash has
      // no transaction id; a bank slip does.
      provider_tx_id: t.method === "cash" ? null : t.reference,
      momo_sender_name: null,
      momo_sender_phone: null,
      received_by: ctx.staff.id,
      received_by_name: ctx.staff.full_name,
      paid_at: at,
      // Cash is settled the moment it is counted. A MoMo/Airtel/bank reference
      // still has to be matched against the message or the statement.
      reconciled: t.method === "cash",
      momo_message_id: null,
      escrow_id: null,
      note: null,
      sync_status: "pending" as const,
      version: 1,
      created_at: at,
      updated_at: at,
      deleted_at: null,
      last_device_id: null,
    }));

  // Every piece that left with a deposit on it becomes a row the shop can
  // refund. One row per sale line, so "how much do we owe in empties?" is the
  // sum of `amount_ugx` where the status is still `held`.
  const deposits: CrateDeposit[] = priced
    .filter((p) => p.depositLine > 0)
    .map((p) => ({
      id: newId("cdp"),
      business_id: ctx.business_id,
      branch_id: ctx.branch_id,
      sale_id: saleId,
      // Filled inside the write transaction, with the receipt it belongs to.
      receipt_no: "",
      customer_id: input.customer?.id ?? null,
      customer_name: input.customer?.name ?? null,
      product_id: p.line.product.id,
      product_name: p.line.product.name,
      quantity: Math.round(p.line.quantity),
      unit_deposit: p.unitDeposit,
      amount_ugx: p.depositLine,
      status: "held" as const,
      held_at: at,
      refunded_at: null,
      refunded_by: null,
      note: input.parked ? "Parked sale — not collected yet" : null,
      sync_status: "pending" as const,
      version: 1,
      created_at: at,
      updated_at: at,
      deleted_at: null,
      last_device_id: null,
    }));

  const movements: StockMovement[] = [];
  const levelsUpdated: { id: string; quantity: number; avg_cost: number; updated_at: string }[] = [];
  const batchWrites: StockBatch[] = [];

  if (!input.parked) {
    // Group the cart by product BEFORE touching the shelf. Two lines of the
    // same product (a sack, then three half-kilos) must deduct 51 750 g in
    // total — not "the last line wins", which is how a shop loses a sack.
    const perProduct = new Map<string, number>();
    for (const p of priced) {
      // A service — a haircut, a screen repair, an airtime top-up — has no shelf
      // to lose anything from. `track_stock: false` is how a salon sells one in
      // the same basket as the shampoo, without the till asking stock a question
      // it cannot answer ("only 0 left").
      if (!p.line.product.track_stock) continue;
      perProduct.set(p.line.product.id, (perProduct.get(p.line.product.id) ?? 0) + p.baseQty);
    }
    // The paper is not a cart line, but it leaves the same shelf: one check,
    // one FEFO plan, one level update for goods and paper together.
    for (const [productId, used] of consumables) {
      perProduct.set(productId, (perProduct.get(productId) ?? 0) + used.quantity);
    }

    const levelsByProduct = new Map<string, StockLevel | undefined>();
    for (const [productId, baseQty] of perProduct) {
      const level = await db.stock_levels
        .where("[branch_id+product_id]")
        .equals([ctx.branch_id, productId])
        .first();
      levelsByProduct.set(productId, level);
      const current = level?.quantity ?? 0;
      // The shelf is counted in base units, so a half-kilo is checked against
      // the same number a sack is: no pack size gets its own private stock.
      const product =
        priced.find((p) => p.line.product.id === productId)?.line.product ??
        consumables.get(productId)!.product;
      if (product.track_stock && current < baseQty) {
        const forJob = consumables.get(productId);
        throw new PosError(
          "stock",
          forJob
            ? `${product.name}: only ${Math.max(0, current)} left — this job needs ${baseQty}.`
            : `${product.name}: only ${Math.max(0, current)} left at ${branch.name}.`,
        );
      }

      // FEFO, in base units, once per product so the batch ledger agrees with
      // the shelf after the whole basket has been taken off it.
      if (baseQty > 0) {
        const batches = await db.stock_batches
          .where("[branch_id+product_id]")
          .equals([ctx.branch_id, productId])
          .toArray();
        const plan = planShelfTake({
          quantityOnHand: current,
          batches: batches.map((b) => ({
            id: b.id,
            remaining_base_qty: b.remaining_base_qty,
            expiry_date: b.expiry_date,
            received_at: b.received_at,
          })),
          baseQty,
        });
        const nextById = new Map(plan.batches.map((b) => [b.id, b.remaining_base_qty]));
        for (const batch of batches) {
          const next = nextById.get(batch.id);
          if (next !== undefined && next !== batch.remaining_base_qty) {
            batchWrites.push({ ...batch, remaining_base_qty: next });
          }
        }
        // The shelf held stock no batch could name — a starter catalogue
        // onboarded before opening batches were written, or a count typed in on
        // another phone. The sale stands (the planner already allowed it); this
        // writes the missing batch down so the ledger explains the shelf from
        // here on instead of drifting for the rest of the shop's life.
        if (plan.unexplained > 0) {
          batchWrites.push(
            reconstructedBatch({
              id: newId("bat"),
              business_id: ctx.business_id,
              branch_id: ctx.branch_id,
              product_id: productId,
              supplier_id: product.supplier_id ?? null,
              shelfBefore: current,
              taken: baseQty,
              costPerBaseUnit: level?.avg_cost_per_base_unit ?? 0,
              at,
              note: "Shelf count reconstructed at the till",
            }),
          );
        }
      }

      if (level) {
        levelsUpdated.push({
          id: level.id,
          quantity: current - baseQty,
          avg_cost: level.avg_cost,
          updated_at: at,
        });
      }
    }

    // One movement per cart line, with a running balance that walks down the
    // shelf — the audit trail keeps the pack each customer actually asked for.
    const running = new Map<string, number>();
    for (const p of priced) {
      // No movement for work: a stock ledger records stock.
      if (!p.line.product.track_stock) continue;
      const productId = p.line.product.id;
      const before = running.get(productId) ?? levelsByProduct.get(productId)?.quantity ?? 0;
      const after = before - p.baseQty;
      running.set(productId, after);
      movements.push({
        id: newId("mv"),
        business_id: ctx.business_id,
        branch_id: ctx.branch_id,
        product_id: productId,
        movement_type: "sale_out",
        quantity: -p.baseQty,
        unit_cost: p.unitCost,
        batch_id: null,
        quantity_after: after,
        reference_type: "sale",
        reference_id: saleId,
        reason: null,
        note: `Sale ${receiptNo}${
          p.line.serving
            ? ` · ${p.line.quantity} × ${p.line.serving}`
            : p.unit
              ? ` · ${p.line.quantity} × ${p.unit.unit_name}`
              : ""
        }`,
        created_by: ctx.staff.id,
        created_by_name: ctx.staff.full_name,
        occurred_at: at,
        device_id: null,
        sync_status: "pending",
        version: 1,
        created_at: at,
        updated_at: at,
        deleted_at: null,
        last_device_id: null,
      });
    }

    // One movement per consumable, on the same running balance: the ream is
    // lighter by the sheets this job printed, and the ledger says why.
    for (const [productId, used] of consumables) {
      const before = running.get(productId) ?? levelsByProduct.get(productId)?.quantity ?? 0;
      const after = before - used.quantity;
      running.set(productId, after);
      movements.push({
        id: newId("mv"),
        business_id: ctx.business_id,
        branch_id: ctx.branch_id,
        product_id: productId,
        movement_type: "sale_out",
        quantity: -used.quantity,
        unit_cost: levelsByProduct.get(productId)?.avg_cost_per_base_unit ?? 0,
        batch_id: null,
        quantity_after: after,
        reference_type: "sale",
        reference_id: saleId,
        reason: null,
        note: `Sale · ${used.label}`,
        created_by: ctx.staff.id,
        created_by_name: ctx.staff.full_name,
        occurred_at: at,
        device_id: null,
        sync_status: "pending",
        version: 1,
        created_at: at,
        updated_at: at,
        deleted_at: null,
        last_device_id: null,
      });
    }
  }

  /* ---------------------------------------------------------------- credit */
  let customer: Customer | null = null;
  let creditEntry: CreditEntry | null = null;
  // A loyalty bill needs a customer too: points belong to a person, not a till.
  // The same block resolves (or creates) the row for a tab and for points.
  const needsCustomer = creditAmount > 0 || Boolean(loyaltyConfig && (earnPoints > 0 || redeemPoints > 0));

  if (needsCustomer && input.customer) {
    // A known customer is found by id; only a stranger needs a phone to be
    // matched or created. The id path matters at the till: the phone bar already
    // resolved the person, and re-deriving them from digits would be a second
    // chance to pick the wrong row.
    const phone = (input.customer.phone ?? "").replace(/[^\d]/g, "");
    customer =
      (input.customer.id ? await db.customers.get(input.customer.id) : undefined) ??
      (phone.length >= 9
        ? await db.customers.where("[business_id+phone]").equals([ctx.business_id, phone]).first()
        : undefined) ??
      null;

    if (!customer) {
      const name = input.customer.name?.trim() ?? "";
      if (name.length < 2 || phone.length < 9) {
        throw new PosError("invalid", "A points sale needs the customer's name and phone number.");
      }
      customer = {
        id: newId("cus"),
        business_id: ctx.business_id,
        name,
        phone,
        location: null,
        credit_limit: 100_000,
        trust_score: 60,
        notes: "Added at the counter",
        last_activity_at: at,
        sync_status: "pending",
        version: 1,
        created_at: at,
        updated_at: at,
        deleted_at: null,
        last_device_id: null,
      };
    } else {
      customer = { ...customer, last_activity_at: at, updated_at: at };
    }

    if (creditAmount <= 0) {
      // Points only — no tab, so no credit entry and no due date.
      sale.customer_id = customer.id;
      sale.customer_name = customer.name;
      customer = { ...customer };
    } else {

    const previous = await db.customers_credit_ledger
      .where("customer_id")
      .equals(customer.id)
      .toArray();
    const balance = previous.sort((a, b) => a.occurred_at.localeCompare(b.occurred_at)).at(-1)?.balance_after ?? 0;

    creditEntry = {
      id: newId("cl"),
      business_id: ctx.business_id,
      branch_id: ctx.branch_id,
      customer_id: customer.id,
      customer_name: customer.name,
      entry_type: "credit_sale",
      amount: creditAmount,
      balance_after: balance + creditAmount,
      sale_id: saleId,
      payment_id: null,
      due_date: new Date(Date.now() + 14 * 86_400_000).toISOString(),
      note: `Ebanja on ${receiptNo}`,
      recorded_by: ctx.staff.id,
      recorded_by_name: ctx.staff.full_name,
      occurred_at: at,
      sync_status: "pending",
      version: 1,
      created_at: at,
      updated_at: at,
      deleted_at: null,
      last_device_id: null,
    };

    sale.customer_id = customer.id;
    sale.customer_name = customer.name;
    }
  }

  /* ---------------------------------------------------------------- escrow */
  let escrow: EscrowTransaction | null = null;
  if (input.escrow) {
    const fee = Math.round(escrowAmount * 0.02);
    escrow = {
      id: newId("esc"),
      business_id: ctx.business_id,
      branch_id: ctx.branch_id,
      sale_id: saleId,
      buyer_name: input.escrow.buyer_name.trim(),
      buyer_phone: input.escrow.buyer_phone.replace(/[^\d]/g, ""),
      order_ref: input.escrow.order_ref,
      amount: escrowAmount,
      fee,
      status: "held",
      courier: input.escrow.courier?.trim() || null,
      delivery_note: input.escrow.delivery_note?.trim() || null,
      release_code_hint: maskPin(input.escrow.pin),
      release_code_hash: await hashPin(input.escrow.order_ref, input.escrow.pin),
      pin_attempts: 0,
      confirmed_by: null,
      held_at: at,
      released_at: null,
      refunded_at: null,
      dispute_reason: null,
      sync_status: "pending",
      version: 1,
      created_at: at,
      updated_at: at,
      deleted_at: null,
      last_device_id: null,
    };
    sale.customer_id = null;
    sale.customer_name = escrow.buyer_name;
  }

  /* ----------------------------------------------------------------- efris */
  const efris: EfrisRecord = {
    id: newId("efris"),
    business_id: ctx.business_id,
    branch_id: ctx.branch_id,
    sale_id: saleId,
    invoice_no: null,
    fiscal_code: null,
    taxable_amount: taxNet,
    vat_amount: taxTotal,
    total,
    status: "pending",
    qr_payload: null,
    submitted_at: null,
    accepted_at: null,
    rejection_reason: null,
    retry_count: 0,
    sync_status: "pending",
    version: 1,
    created_at: at,
    updated_at: at,
    deleted_at: null,
    last_device_id: null,
  };

  /**
   * The tax ledger rows for this sale: one per class/rate, not one per item.
   * Built before the transaction so the write is a single `bulkPut`, and skipped
   * for a parked sale because held goods are not a taxable supply yet.
   */
  const taxPostings = input.parked
    ? []
    : buildTaxPostings({
        business_id: ctx.business_id,
        branch_id: ctx.branch_id,
        source_type: "sale",
        source_id: saleId,
        at,
        rows: basketPostings({
          lines: priced.map((p) => ({ breakdown: p.taxed.breakdown, rule_id: p.taxed.rule_id })),
        }),
        note: null,
      });

  const auditId = newId("aud");
  const outbox = (entity: string, entity_id: string, payload: unknown) => ({
    id: newId("op"),
    business_id: ctx.business_id,
    entity,
    entity_id,
    op: "upsert" as const,
    payload,
    status: "pending" as const,
    attempts: 0,
    last_error: null,
    created_at: at,
    synced_at: null,
  });

  /* -------------------------------------------------------------- warranty */
  // One record per serialised unit, built before the transaction so an invalid
  // IMEI or a switched-off policy stops the sale while the customer is still at
  // the counter — not after the stock has left the shelf.
  let warrantyRows: WarrantyRecord[] = [];
  if (!input.parked) {
    try {
      const plan = await warrantyPlanForSale({
        ctx,
        sale: {
          id: saleId,
          receipt_no: sale.receipt_no,
          sale_at: sale.sale_at,
          customer_id: sale.customer_id,
          customer_name: sale.customer_name,
        },
        customer: customer ? { id: customer.id, name: customer.name, phone: customer.phone } : null,
        at,
        lines: priced.map((p) => ({
          product: p.line.product,
          quantity: Math.round(p.line.quantity),
          serials: p.line.serials ?? [],
        })),
      });
      warrantyRows = plan.records;
    } catch (error) {
      throw new PosError(
        "invalid",
        error instanceof WarrantyError ? error.message : "This sale could not register its warranty.",
      );
    }
  }

  /** Filled inside the transaction, returned with the sale. */
  let loyaltyResult: CompletedSale["loyalty"] = null;
  let coreEntries: CoreLedgerEntry[] = [];
  let paidSessions: TimedSession[] = [];
  let recipeDeduction: SaleDeduction = { lines: [], pantry: [] };
  const tradeInState: { ticket: TradeInTicket | null } = { ticket: null };

  await db.transaction(
    "rw",
    [
      db.sales, db.sale_items, db.payments, db.stock_levels, db.stock_batches, db.stock_movements,
      db.customers, db.customers_credit_ledger, db.escrow_transactions,
      db.efris_tax_records, db.tax_postings, db.audit_logs, db.outbox, db.meta,
      db.crate_deposits, db.loyalty_ledger, db.warranty_records, db.trade_ins,
      db.core_ledger_entries, db.timed_sessions,
      db.recipes, db.recipe_ingredients, db.businesses,
    ],
    async () => {
      receiptNo = await nextReceiptNo(seqKey, branch.code, branch.id);
      sale.receipt_no = receiptNo;
      for (const row of warrantyRows) row.receipt_no = receiptNo;
      // The receipt number goes on every movement that has not said something
      // more specific — a print job's paper movement names the job.
      for (const m of movements) if (!m.note) m.note = `Sale ${receiptNo}`;
      for (const d of deposits) d.receipt_no = receiptNo;

      // The core ledger rows quote the receipt the customer is holding, so they
      // are built here — the receipt number only exists inside this transaction.
      coreEntries =
        input.parked || coreLines.length === 0
          ? []
          : buildCoreEntries({
              ctx,
              saleId,
              receiptNo,
              customer: customer ? { id: customer.id, name: customer.name, phone: customer.phone } : null,
              at,
              lines: coreLines,
            });

      await db.sales.put(sale);
      await db.sale_items.bulkPut(items);
      if (payments.length) await db.payments.bulkPut(payments);
      // A parked sale reserves nothing, so it holds no deposit either.
      if (deposits.length && !input.parked) await db.crate_deposits.bulkPut(deposits);
      if (coreEntries.length) await db.core_ledger_entries.bulkPut(coreEntries);
      if (movements.length) await db.stock_movements.bulkPut(movements);
      if (batchWrites.length) await db.stock_batches.bulkPut(batchWrites);
      for (const lvl of levelsUpdated) {
        await db.stock_levels.update(lvl.id, {
          quantity: lvl.quantity,
          avg_cost: lvl.avg_cost,
          updated_at: lvl.updated_at,
        });
      }
      if (customer) await db.customers.put(customer);
      if (creditEntry) await db.customers_credit_ledger.put(creditEntry);

      /**
       * The points, in the sale's own transaction.
       *
       * Redeem first, then earn, so the chain reads the way the customer lived
       * it: "I had 120, spent 100, paid 2 000, earned 2 — I hold 22." A bill
       * that tries to spend more than the ledger holds is refused here, which
       * rolls the whole sale back rather than writing a negative balance.
       */
      if (loyaltyConfig && customer && !input.parked) {
        const prior = await db.loyalty_ledger.where("customer_id").equals(customer.id).toArray();
        let balance = nextBalance(prior);
        if (redeemPoints > balance) {
          throw new PosError(
            "invalid",
            `${customer.name} holds ${balance} points — this bill asks for ${redeemPoints}.`,
          );
        }
        const rows: LoyaltyLedger[] = [];
        if (redeemPoints > 0) {
          balance -= redeemPoints;
          rows.push(
            buildRedeemEntry({
              ctx,
              customerId: customer.id,
              customerName: customer.name,
              saleId,
              points: redeemPoints,
              balanceAfter: balance,
              valueUgx: redeemValue,
              reason: `Points spent on ${receiptNo}`,
              occurredAt: at,
            }),
          );
        }
        if (earnPoints > 0) {
          balance += earnPoints;
          rows.push(
            buildEarnEntry({
              ctx,
              customerId: customer.id,
              customerName: customer.name,
              saleId,
              points: earnPoints,
              balanceAfter: balance,
              valueUgx: valueOfPoints(earnPoints, loyaltyConfig),
              reason: `Earned on ${receiptNo}`,
              occurredAt: at,
              expiryDays: loyaltyConfig.expiry_days,
            }),
          );
        }
        if (rows.length > 0) {
          await db.loyalty_ledger.bulkPut(rows);
          loyaltyResult = {
            earned: earnPoints,
            redeemed: redeemPoints,
            discountUgx: redeemValue,
            balanceAfter: balance,
          };
        }
      }
      if (warrantyRows.length) await db.warranty_records.bulkPut(warrantyRows);

      // The bill settles the clock. The frozen `total_ugx` is untouched — the
      // receipt quotes the same figure the cashier read out at the station.
      if (billedSessions.length > 0) {
        paidSessions = billedSessions.map((session) => ({
          ...session,
          status: "PAID" as const,
          sale_id: saleId,
          updated_at: at,
          version: session.version + 1,
          sync_status: "pending" as const,
        }));
        await db.timed_sessions.bulkPut(paidSessions);
      }

      /**
       * The recipe's raw materials, after the sold lines have moved.
       *
       * A plate is not a sack: the dish left the shelf as a menu item and its
       * ingredients leave now. This never blocks the sale — a raw material at
       * zero goes negative and is reported back as "Check Pantry".
       */
      if (!input.parked) {
        recipeDeduction = await deductRecipesForSale({ ctx, items, receiptNo, at, saleId });
      }

      // The credit is spent: the ticket is closed against this sale, so the same
      // device cannot pay for a second bill. The customer on the sale is the
      // customer who handed it over, when the bill did not name one.
      if (tradeInTicket) {
        const restocked = restockPatch(tradeInTicket, saleId, at);
        await db.trade_ins.put(restocked);
        if (!sale.customer_id && tradeInTicket.customer_id) {
          sale.customer_id = tradeInTicket.customer_id;
          sale.customer_name = tradeInTicket.customer_name;
        }
        tradeInState.ticket = restocked;
      }

      if (escrow) await db.escrow_transactions.put(escrow);
      if (!input.parked) await db.efris_tax_records.put(efris);
      if (taxPostings.length) await db.tax_postings.bulkPut(taxPostings);

      await db.audit_logs.put({
        id: auditId,
        business_id: ctx.business_id,
        branch_id: ctx.branch_id,
        actor_id: ctx.staff.id,
        actor_name: ctx.staff.full_name,
        actor_role: ctx.role,
        action: "insert",
        table_name: "sales",
        record_id: saleId,
        entity_label: `Receipt ${receiptNo} · ${total.toLocaleString()} UGX`,
        before: null,
        after: {
          total,
          subtotal,
          discount_total: discountTotal,
          tenders: clean,
          credit: creditAmount,
          escrow: Boolean(escrow),
          session_id: ctx.session_id ?? null,
          approved_by: ctx.approved_by?.id ?? null,
        },
        reason: input.parked ? "Sale held" : null,
        device_id: ctx.device_id ?? null,
        session_id: ctx.session_id ?? null,
        approved_by: ctx.approved_by?.id ?? null,
        approved_by_name: ctx.approved_by?.full_name ?? null,
        ip: null,
        created_at: at,
        sync_status: "pending",
      });

      await db.outbox.bulkAdd([
        outbox("sales", saleId, sale),
        ...items.map((i) => outbox("sale_items", i.id, i)),
        ...payments.map((p) => outbox("payments", p.id, p)),
        ...movements.map((m) => outbox("stock_movements", m.id, m)),
        ...(creditEntry ? [outbox("customers_credit_ledger", creditEntry.id, creditEntry)] : []),
        ...(await db.loyalty_ledger.where("sale_id").equals(saleId).toArray()).map((row) =>
          outbox("loyalty_ledger", row.id, row),
        ),
        ...warrantyRows.map((row) => outbox("warranty_records", row.id, row)),
        ...coreEntries.map((row) => outbox("core_ledger_entries", row.id, row)),
        ...paidSessions.map((row) => outbox("timed_sessions", row.id, row)),
        ...(tradeInState.ticket ? [outbox("trade_ins", tradeInState.ticket.id, tradeInState.ticket)] : []),
        ...(escrow ? [outbox("escrow_transactions", escrow.id, escrow)] : []),
        ...(input.parked ? [] : [outbox("efris_tax_records", efris.id, efris)]),
        ...taxPostings.map((p) => outbox("tax_postings", p.id, p)),
        outbox("audit_logs", auditId, { table: "sales", record_id: saleId }),
      ]);
    },
  );

  const elapsedMs =
    (typeof performance !== "undefined" ? performance.now() : Date.now()) - started;

  return {
    sale,
    items,
    payments,
    total,
    depositTotal,
    coreTotal,
    coreEntries,
    change,
    creditEntry,
    escrow,
    customer,
    loyalty: loyaltyResult,
    recipes: recipeDeduction,
    warranties: warrantyRows,
    tradeIn: tradeInState.ticket
      ? {
          ticket_no: tradeInState.ticket.ticket_no,
          amount: tradeInState.ticket.appraised_value_ugx,
          device_model: tradeInState.ticket.device_model,
        }
      : null,
    elapsedMs,
  };
}

/* -------------------------------------------------------------------------- */
/* Void                                                                        */
/* -------------------------------------------------------------------------- */

export type VoidSaleInput = {
  ctx: PosCtx;
  sale: Sale;
  /** Why the till took the sale back. Printed in the audit trail. */
  reason: string;
};

export type VoidedSale = {
  sale: Sale;
  /** Base units put back on the shelf. */
  unitsReturned: number;
  /** Points the ledger moved to make the customer whole again. */
  loyalty: { reversed: number; returned: number };
  creditReversed: number;
  /** Warranty promises withdrawn with the receipt. */
  warrantiesVoided: number;
  /** Trade-in credits freed to be spent again. */
  tradeInsReleased: number;
  /** Core deposits released — no payout, because the void refunds the bill. */
  coresReleased: number;
};

/**
 * Take a completed sale back.
 *
 * A void is not a delete and not an edit: it is a set of **new** rows that undo
 * what the sale did, so the history of the mistake remains readable.
 *
 *   · the goods come back to the shelf (`return_in`, one movement per line),
 *   · the tax postings are mirrored negative, so the period nets out,
 *   · a tab is reduced by exactly what the sale added to it,
 *   · deposits the customer paid are released,
 *   · and the points are put back where they belong: **earned points are taken
 *     away, spent points are returned**. A voided bill must never leave a
 *     customer holding loyalty they did not pay for — or missing points they did.
 *
 * The sale's row is turned to `voided` rather than removed; `sale.void` is an
 * Owner/Manager permission, and the audit row names both the cashier and why.
 */
export async function voidSale(input: VoidSaleInput): Promise<VoidedSale> {
  assertCanWrite("sale");
  const { ctx, sale } = input;
  if (!can(ctx.role, "sale.void")) {
    throw new PosError("invalid", "Only an Owner or Manager can void a sale.");
  }
  const reason = input.reason.trim();
  if (reason.length < 5) {
    throw new PosError("invalid", "Write why the sale is being voided.");
  }
  if (sale.status === "voided") throw new PosError("invalid", "That sale is already voided.");
  if (sale.status !== "completed") {
    throw new PosError("invalid", "Only a completed sale can be voided. A held sale is cancelled, not voided.");
  }

  const db = getDb();
  const at = nowIso();
  const items = await db.sale_items.where("sale_id").equals(sale.id).toArray();

  // ---- stock back on the shelf, one movement per line
  const levels = await db.stock_levels.where("branch_id").equals(sale.branch_id).toArray();
  const levelByProduct = new Map(levels.map((level) => [level.product_id, level]));
  const movements: StockMovement[] = [];
  const levelUpdates: { id: string; quantity: number }[] = [];
  let unitsReturned = 0;
  for (const item of items) {
    if (item.base_qty <= 0) continue;
    const level = levelByProduct.get(item.product_id);
    const before = level?.quantity ?? 0;
    unitsReturned += item.base_qty;
    if (level) levelUpdates.push({ id: level.id, quantity: before + item.base_qty });
    movements.push({
      id: newId("mv"),
      business_id: sale.business_id,
      branch_id: sale.branch_id,
      product_id: item.product_id,
      movement_type: "return_in",
      quantity: item.base_qty,
      unit_cost: item.unit_cost,
      batch_id: null,
      quantity_after: before + item.base_qty,
      reference_type: "sale",
      reference_id: sale.id,
      reason: "Sale voided",
      note: `Void ${sale.receipt_no} · ${reason}`,
      created_by: ctx.staff.id,
      created_by_name: ctx.staff.full_name,
      occurred_at: at,
      device_id: null,
      sync_status: "pending",
      version: 1,
      created_at: at,
      updated_at: at,
      deleted_at: null,
      last_device_id: null,
    });
  }

  // ---- tax: mirror the postings negative, so the period nets to zero
  const postings = await db.tax_postings
    .where("[source_type+source_id]")
    .equals(["sale", sale.id])
    .toArray();
  const reversalPostings: TaxPosting[] = postings.map((posting) => ({
    ...posting,
    id: newId("txp"),
    source_type: "refund",
    net: -posting.net,
    tax: -posting.tax,
    gross: -posting.gross,
    posted_at: at,
    period: at.slice(0, 7),
    note: `Void of ${sale.receipt_no} · ${reason}`,
    sync_status: "pending",
    version: 1,
    created_at: at,
    updated_at: at,
    deleted_at: null,
    last_device_id: null,
  }));

  // ---- credit: reduce the tab by exactly what this sale put on it
  let creditReversed = 0;
  let creditEntry: CreditEntry | null = null;
  // `sale_id` is not an index on the tab ledger (the customer is), so the tab is
  // read through the customer the sale was written to.
  const saleCredit = sale.customer_id
    ? await db.customers_credit_ledger.where("customer_id").equals(sale.customer_id).toArray()
    : [];
  const original = saleCredit.find((entry) => entry.sale_id === sale.id && entry.entry_type === "credit_sale") ?? null;
  if (original) {
    const prior = await db.customers_credit_ledger.where("customer_id").equals(original.customer_id).toArray();
    const balance = prior.sort((a, b) => a.occurred_at.localeCompare(b.occurred_at)).at(-1)?.balance_after ?? 0;
    creditReversed = original.amount;
    creditEntry = {
      id: newId("cl"),
      business_id: sale.business_id,
      branch_id: sale.branch_id,
      customer_id: original.customer_id,
      customer_name: original.customer_name,
      entry_type: "adjustment",
      amount: -original.amount,
      balance_after: Math.max(0, balance - original.amount),
      sale_id: sale.id,
      payment_id: null,
      due_date: null,
      note: `Void of ${sale.receipt_no} · ${reason}`,
      recorded_by: ctx.staff.id,
      recorded_by_name: ctx.staff.full_name,
      occurred_at: at,
      sync_status: "pending",
      version: 1,
      created_at: at,
      updated_at: at,
      deleted_at: null,
      last_device_id: null,
    };
  }

  // ---- deposits: the empties never really left, so the hold is released
  const deposits = await db.crate_deposits.where("sale_id").equals(sale.id).toArray();
  const heldDeposits = deposits
    .filter((deposit) => deposit.status === "held")
    .map((deposit) => ({
      ...deposit,
      status: "refunded" as const,
      refunded_at: at,
      refunded_by: ctx.staff.id,
      note: `Sale voided · ${reason}`,
      updated_at: at,
      version: deposit.version + 1,
      sync_status: "pending" as const,
    }));

  // ---- cores: the part was never really sold, so its deposit was never held.
  // Nothing is paid out here: the void's own refund returns the bill, and the
  // drawer must not count the same money twice.
  const soldCores = await db.core_ledger_entries.where("sale_id").equals(sale.id).toArray();
  const releasedCores = releaseCoreEntriesForVoid(soldCores, reason, at);

  // ---- loyalty: take back what was earned, give back what was spent
  let loyaltyRows: LoyaltyLedger[] = [];
  if (sale.customer_id) {
    const entries = await db.loyalty_ledger.where("customer_id").equals(sale.customer_id).toArray();
    loyaltyRows = buildVoidEntries({
      ctx,
      saleId: sale.id,
      receiptNo: sale.receipt_no,
      customerId: sale.customer_id,
      customerName: sale.customer_name ?? "Customer",
      existing: entries,
      at,
      reason,
    });
  }

  const nextSale: Sale = {
    ...sale,
    status: "voided",
    voided_at: at,
    voided_by: ctx.staff.full_name,
    void_reason: reason,
    updated_at: at,
    version: sale.version + 1,
    sync_status: "pending",
  };

  const auditId = newId("aud");
  const audit = {
    id: auditId,
    business_id: sale.business_id,
    branch_id: sale.branch_id,
    actor_id: ctx.staff.id,
    actor_name: ctx.staff.full_name,
    actor_role: ctx.role,
    action: "void" as const,
    table_name: "sales",
    record_id: sale.id,
    entity_label: `Receipt ${sale.receipt_no} voided · ${sale.total.toLocaleString()} UGX · ${reason}`,
    before: { status: sale.status, total: sale.total },
    after: {
      status: "voided",
      units_returned: unitsReturned,
      credit_reversed: creditReversed,
      loyalty_rows: loyaltyRows.length,
      tax_postings_reversed: reversalPostings.length,
    },
    reason,
    device_id: ctx.device_id ?? null,
    session_id: ctx.session_id ?? null,
    approved_by: ctx.approved_by?.id ?? null,
    approved_by_name: ctx.approved_by?.full_name ?? null,
    ip: null,
    created_at: at,
    sync_status: "pending" as const,
  };

  // A warranty is a promise attached to *this* receipt. Void the receipt and the
  // promise has to go with it — otherwise the customer keeps a live 12-month
  // card for a phone they handed back, and the shop honours it.
  const soldWarranties = await db.warranty_records.where("sale_id").equals(sale.id).toArray();
  const voidedWarranties = voidWarrantyRecords(
    soldWarranties.filter((row) => row.deleted_at === null && row.status !== "VOIDED"),
    at,
  );

  // A timed session was billed by this receipt. Voiding the bill hands the
  // clock back as unpaid — the minutes were used, so the session is not erased,
  // it simply owes money again and can be billed again or written off.
  const settledSessions = (
    await db.timed_sessions.where("sale_id").equals(sale.id).toArray()
  ).filter((row) => row.deleted_at === null && row.status === "PAID" && row.total_ugx > 0);
  const reopenedSessions: TimedSession[] = settledSessions.map((row) => ({
    ...row,
    status: "STOPPED_UNPAID",
    sale_id: null,
    note: `Bill ${sale.receipt_no} voided · ${reason}`,
    updated_at: at,
    version: row.version + 1,
    sync_status: "pending" as const,
  }));

  // A trade-in credit lived on the voided bill. The device is back on the shelf
  // (the lines above put it there); the credit goes back on its ticket, unspent,
  // so it can pay for the customer's next bill instead of vanishing.
  const spentTickets = (await db.trade_ins.where("linked_sale_id").equals(sale.id).toArray()).filter(
    (row) => row.deleted_at === null && row.status === "RESTOCKED",
  );
  const releasedTickets = spentTickets.map((row) => releasePatch(row, at));

  const outbox = (entity: string, entity_id: string, payload: unknown) => ({
    id: newId("op"),
    business_id: sale.business_id,
    entity,
    entity_id,
    op: "upsert" as const,
    payload,
    status: "pending" as const,
    attempts: 0,
    last_error: null,
    created_at: at,
    synced_at: null,
  });

  await db.transaction(
    "rw",
    [
      db.sales, db.stock_levels, db.stock_movements, db.tax_postings, db.customers_credit_ledger,
      db.crate_deposits, db.loyalty_ledger, db.audit_logs, db.outbox,
      db.warranty_records, db.trade_ins, db.core_ledger_entries, db.timed_sessions,
    ],
    async () => {
      await db.sales.put(nextSale);
      if (reopenedSessions.length) await db.timed_sessions.bulkPut(reopenedSessions);
      for (const update of levelUpdates) {
        await db.stock_levels.update(update.id, { quantity: update.quantity, updated_at: at });
      }
      if (movements.length) await db.stock_movements.bulkPut(movements);
      if (reversalPostings.length) await db.tax_postings.bulkPut(reversalPostings);
      if (creditEntry) await db.customers_credit_ledger.put(creditEntry);
      if (heldDeposits.length) await db.crate_deposits.bulkPut(heldDeposits);
      if (loyaltyRows.length) await db.loyalty_ledger.bulkPut(loyaltyRows);
      if (voidedWarranties.length) await db.warranty_records.bulkPut(voidedWarranties);
      if (releasedTickets.length) await db.trade_ins.bulkPut(releasedTickets);
      if (releasedCores.length) await db.core_ledger_entries.bulkPut(releasedCores);
      await db.audit_logs.put(audit);
      await db.outbox.bulkAdd([
        outbox("sales", sale.id, nextSale),
        ...movements.map((movement) => outbox("stock_movements", movement.id, movement)),
        ...reversalPostings.map((posting) => outbox("tax_postings", posting.id, posting)),
        ...(creditEntry ? [outbox("customers_credit_ledger", creditEntry.id, creditEntry)] : []),
        ...heldDeposits.map((deposit) => outbox("crate_deposits", deposit.id, deposit)),
        ...loyaltyRows.map((row) => outbox("loyalty_ledger", row.id, row)),
        ...voidedWarranties.map((row) => outbox("warranty_records", row.id, row)),
        ...releasedTickets.map((row) => outbox("trade_ins", row.id, row)),
        ...releasedCores.map((row) => outbox("core_ledger_entries", row.id, row)),
        ...reopenedSessions.map((row) => outbox("timed_sessions", row.id, row)),
        outbox("audit_logs", auditId, audit),
      ]);
    },
  );

  const earnedBack = loyaltyRows
    .filter((row) => row.points < 0)
    .reduce((sum, row) => sum + Math.abs(row.points), 0);
  const returned = loyaltyRows
    .filter((row) => row.points > 0)
    .reduce((sum, row) => sum + row.points, 0);

  return {
    sale: nextSale,
    unitsReturned,
    loyalty: { reversed: earnedBack, returned },
    creditReversed,
    warrantiesVoided: voidedWarranties.length,
    tradeInsReleased: releasedTickets.length,
    coresReleased: releasedCores.length,
  };
}

/* -------------------------------------------------------------------------- */
/* Escrow release                                                              */
/* -------------------------------------------------------------------------- */

export async function confirmEscrowDelivery(args: {
  ctx: PosCtx;
  escrow: EscrowTransaction;
  pin: string;
  confirmedBy: "buyer" | "rider" | "shop";
}): Promise<{ released_at: string; amount: number }> {
  const db = getDb();
  const { escrow, pin, ctx } = args;
  const at = nowIso();

  const hash = await hashPin(escrow.order_ref, pin);
  const matches = escrow.release_code_hash !== null && hash === escrow.release_code_hash;

  if (!matches) {
    const attempts = escrow.pin_attempts + 1;
    await db.transaction("rw", db.escrow_transactions, db.audit_logs, async () => {
      await db.escrow_transactions.update(escrow.id, { pin_attempts: attempts, updated_at: at });
      await db.audit_logs.put({
        id: newId("aud"),
        business_id: ctx.business_id,
        branch_id: ctx.branch_id,
        actor_id: ctx.staff.id,
        actor_name: ctx.staff.full_name,
        actor_role: ctx.role,
        action: "permission_denied",
        table_name: "escrow_transactions",
        record_id: escrow.id,
        entity_label: `Wrong delivery PIN for ${escrow.order_ref} (attempt ${attempts})`,
        before: { pin_attempts: escrow.pin_attempts },
        after: { pin_attempts: attempts },
        reason: "escrow_pin_mismatch",
        device_id: null,
        ip: null,
        created_at: at,
        sync_status: "pending",
      });
    });
    throw new PosError("invalid", "That PIN does not match this order.");
  }

  if (escrow.status !== "held") {
    throw new PosError("invalid", "This order is not holding funds.");
  }

  const released: EscrowTransaction = {
    ...escrow,
    status: "released",
    released_at: at,
    confirmed_by: args.confirmedBy,
    updated_at: at,
    version: escrow.version + 1,
  };

  const payment: Payment = {
    id: newId("pay"),
    business_id: ctx.business_id,
    branch_id: ctx.branch_id,
    sale_id: escrow.sale_id,
    customer_id: null,
    expense_id: null,
    direction: "in",
    method: "escrow",
    amount: escrow.amount,
    reference: escrow.order_ref,
    provider_tx_id: null,
    momo_sender_name: escrow.buyer_name,
    momo_sender_phone: escrow.buyer_phone,
    received_by: ctx.staff.id,
    received_by_name: ctx.staff.full_name,
    paid_at: at,
    reconciled: true,
    momo_message_id: null,
    escrow_id: escrow.id,
    note: `Escrow released by ${args.confirmedBy}`,
    sync_status: "pending",
    version: 1,
    created_at: at,
    updated_at: at,
    deleted_at: null,
    last_device_id: null,
  };

  await db.transaction(
    "rw",
    db.escrow_transactions,
    db.payments,
    db.audit_logs,
    db.outbox,
    db.sales,
    async () => {
      await db.escrow_transactions.put(released);
      await db.payments.put(payment);
      if (escrow.sale_id) {
        await db.sales.update(escrow.sale_id, {
          amount_paid: escrow.amount,
          payment_status: "paid",
          updated_at: at,
        });
      }
      await db.audit_logs.put({
        id: newId("aud"),
        business_id: ctx.business_id,
        branch_id: ctx.branch_id,
        actor_id: ctx.staff.id,
        actor_name: ctx.staff.full_name,
        actor_role: ctx.role,
        action: "update",
        table_name: "escrow_transactions",
        record_id: escrow.id,
        entity_label: `Escrow ${escrow.order_ref} released · ${escrow.amount.toLocaleString()} UGX`,
        before: { status: "held" },
        after: { status: "released", confirmed_by: args.confirmedBy },
        reason: null,
        device_id: null,
        ip: null,
        created_at: at,
        sync_status: "pending",
      });
      await db.outbox.bulkAdd([
        {
          id: newId("op"), business_id: ctx.business_id, entity: "escrow_transactions",
          entity_id: escrow.id, op: "upsert", payload: released, status: "pending",
          attempts: 0, last_error: null, created_at: at, synced_at: null,
        },
        {
          id: newId("op"), business_id: ctx.business_id, entity: "payments",
          entity_id: payment.id, op: "upsert", payload: payment, status: "pending",
          attempts: 0, last_error: null, created_at: at, synced_at: null,
        },
      ]);
    },
  );

  return { released_at: at, amount: escrow.amount };
}
