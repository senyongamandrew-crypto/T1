import type { CreditEntry, Payment, Sale, SaleItem } from "@/types/domain";
import { PAYMENT_METHODS, type PaymentMethod } from "@/lib/domain";

export type DayPoint = { key: string; label: string; total: number; count: number };

export function dayKey(d: Date) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function dailySeries(sales: Sale[], days: number, now = new Date()): DayPoint[] {
  const points: DayPoint[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(now);
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - i);
    const key = dayKey(d);
    const rows = sales.filter((s) => dayKey(new Date(s.sale_at)) === key);
    points.push({
      key,
      label: WEEKDAYS[d.getDay()],
      total: rows.reduce((sum, s) => sum + s.total, 0),
      count: rows.length,
    });
  }
  return points;
}

export function isToday(value: string, now = new Date()) {
  return dayKey(new Date(value)) === dayKey(now);
}

export type SalesSummary = {
  /** Trading revenue: the goods, net of money the shop is only holding. */
  total: number;
  count: number;
  cost: number;
  tax: number;
  discount: number;
  grossProfit: number;
  avgTicket: number;
  /**
   * Refundable empties and cores inside the bills — a liability, not a sale.
   * Reported beside the total so a shop can see both without adding them.
   */
  held: number;
};

export function summarise(sales: Sale[]): SalesSummary {
  // A deposit or a core is the customer's money until the empty or the old part
  // comes back. Counting it as trading would inflate every margin on the home
  // screen, so it is taken out here and reported separately.
  const held = sales.reduce((s, x) => s + (x.deposit_total ?? 0) + (x.core_total ?? 0), 0);
  const total = sales.reduce((s, x) => s + x.total, 0) - held;
  const cost = sales.reduce((s, x) => s + x.cost_total, 0);
  const tax = sales.reduce((s, x) => s + x.tax_total, 0);
  const discount = sales.reduce((s, x) => s + x.discount_total, 0);
  return {
    total,
    count: sales.length,
    cost,
    tax,
    discount,
    // Trading margin. VAT is collected for URA, not earned; it is reported
    // separately so the Owner sees the real shop margin.
    grossProfit: total - cost,
    avgTicket: sales.length ? Math.round(total / sales.length) : 0,
    held,
  };
}

export function receivedByMethod(payments: Payment[]) {
  // Built from the union rather than typed out: a rail added to PAYMENT_METHODS
  // used to compile fine here and silently vanish from every payment report.
  const acc = Object.fromEntries(PAYMENT_METHODS.map((m) => [m, 0])) as Record<PaymentMethod, number>;
  for (const p of payments) {
    if (p.direction !== "in") continue;
    acc[p.method] += p.amount;
  }
  return acc;
}

export function topProducts(items: SaleItem[], limit = 5) {
  const map = new Map<string, { name: string; qty: number; revenue: number }>();
  for (const item of items) {
    if (item.is_voided) continue;
    const prev = map.get(item.product_id) ?? { name: item.product_name, qty: 0, revenue: 0 };
    prev.qty += item.quantity;
    prev.revenue += item.line_total;
    map.set(item.product_id, prev);
  }
  return [...map.values()].sort((a, b) => b.revenue - a.revenue).slice(0, limit);
}

export function growthPercent(current: number, previous: number) {
  if (!previous) return current > 0 ? 100 : 0;
  return ((current - previous) / previous) * 100;
}


/* -------------------------------------------------------------------------- */
/* Ebanja (credit) state                                                       */
/* -------------------------------------------------------------------------- */

export type CreditStateEntry = {
  balance: number;
  /** Part of the balance that is past its due date (FIFO: newest invoices are not yet due). */
  overdue: number;
  oldestDue: string | null;
  lastActivity: string;
};

/**
 * Derives a customer's position from the append-only ledger.
 * A customer owes `balance`. Whatever part of that balance cannot be covered
 * by invoices that are still within their 14-day terms is overdue.
 */
export function creditState(entries: CreditEntry[], now = Date.now()): Map<string, CreditStateEntry> {
  const grouped = new Map<string, CreditEntry[]>();
  for (const e of entries) {
    const list = grouped.get(e.customer_id) ?? [];
    list.push(e);
    grouped.set(e.customer_id, list);
  }

  const out = new Map<string, CreditStateEntry>();
  for (const [customerId, list] of grouped) {
    const sorted = [...list].sort((a, b) => a.occurred_at.localeCompare(b.occurred_at));
    const last = sorted[sorted.length - 1];
    const balance = last.balance_after;

    let notYetDue = 0;
    let oldestDue: string | null = null;
    for (const e of sorted) {
      if (e.entry_type !== "credit_sale" || !e.due_date) continue;
      if (new Date(e.due_date).getTime() >= now) notYetDue += e.amount;
      else if (!oldestDue || e.due_date < oldestDue) oldestDue = e.due_date;
    }

    const overdue = Math.max(0, Math.min(balance, balance - notYetDue));
    out.set(customerId, {
      balance,
      overdue,
      oldestDue: overdue > 0 ? oldestDue : null,
      lastActivity: last.occurred_at,
    });
  }
  return out;
}
