/**
 * Kukopa (credit) math: who owes what, for how long, and how safe they are.
 */

import type { CreditEntry, Customer } from "@/types/domain";

export type Reliability = "excellent" | "good" | "watch" | "risky";

export function daysOverdue(oldestDue: string | null, now: Date = new Date()): number {
  if (!oldestDue) return 0;
  const ms = now.getTime() - new Date(oldestDue).getTime();
  return ms <= 0 ? 0 : Math.floor(ms / 86_400_000);
}

/**
 * A badge the shop can act on. Trust score alone is a number the owner typed
 * once; how long the money has actually sat there is the fact. The worse of
 * the two wins.
 */
export function reliabilityOf(input: {
  trustScore: number;
  daysOverdue: number;
  balance: number;
}): Reliability {
  if (input.balance <= 0) return "excellent";
  if (input.daysOverdue > 30 || input.trustScore < 45) return "risky";
  if (input.daysOverdue > 7 || input.trustScore < 65) return "watch";
  if (input.trustScore >= 85 && input.daysOverdue <= 3) return "excellent";
  return "good";
}

export type Debtor = {
  customer: Customer;
  balance: number;
  overdue: number;
  oldest_due: string | null;
  days_overdue: number;
  reliability: Reliability;
  last_activity: string;
  /** What the shop extended, versus what is still owed. */
  utilisation: number;
};

export function buildDebtors(args: {
  customers: Customer[];
  entries: CreditEntry[];
  balances: Map<string, { balance: number; overdue: number; oldestDue: string | null; lastActivity: string }>;
  now?: Date;
}): Debtor[] {
  const now = args.now ?? new Date();
  return args.customers
    .map((customer) => {
      const state = args.balances.get(customer.id);
      const balance = Math.max(0, state?.balance ?? 0);
      const overdue = Math.max(0, state?.overdue ?? 0);
      const oldest = overdue > 0 ? (state?.oldestDue ?? null) : null;
      const dod = daysOverdue(oldest, now);
      return {
        customer,
        balance,
        overdue,
        oldest_due: oldest,
        days_overdue: dod,
        reliability: reliabilityOf({ trustScore: customer.trust_score, daysOverdue: dod, balance }),
        last_activity: state?.lastActivity ?? customer.created_at,
        utilisation: customer.credit_limit > 0 ? (balance / customer.credit_limit) * 100 : 0,
      };
    })
    .filter((d) => d.balance > 0)
    .sort((a, b) => b.days_overdue - a.days_overdue || b.balance - a.balance);
}

export function summariseDebtors(rows: Debtor[]) {
  const total = rows.reduce((s, r) => s + r.balance, 0);
  const overdue = rows.reduce((s, r) => s + r.overdue, 0);
  return {
    total,
    overdue,
    count: rows.length,
    overdueCount: rows.filter((r) => r.overdue > 0).length,
    oldestDays: rows.reduce((max, r) => Math.max(max, r.days_overdue), 0),
    riskyCount: rows.filter((r) => r.reliability === "risky" || r.reliability === "watch").length,
  };
}

/** "12 days late" / "due today" / "due in 4 days" — for the row subtitle. */
export function dueLabel(days: number): "overdue" | "today" | "soon" | "later" {
  if (days > 0) return "overdue";
  if (days === 0) return "today";
  if (days <= 7) return "soon";
  return "later";
}
